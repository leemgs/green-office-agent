// 시간의 방 선물 상자 게임 자동 도전: 입장 → 플레이 → 랭킹 확인 → (목표 순위까지) 재도전.
// 재도전은 물방울 10개가 소모되므로 attempts(최대 도전 횟수)에서 반드시 멈춘다.

const { playMemoryGame, markBoard } = require('./memory-game');
const { readRankingTab, clip } = require('./time-room');

const START_RE = /^(게임 )?시작$/;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function waitFor(fn, timeoutMs, pollMs = 100) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await fn();
    if (value) return value;
    if (Date.now() >= deadline) return null;
    await sleep(pollMs);
  }
}

// ── 순수 함수 ──
// 랭킹 탭 텍스트에서 내 순위/점수를 읽는다. 예) "... 3 지현 4 칩헤드나 950 5 재희 946 ..."
function parseMyRank(text, nickname) {
  if (!text) return null;
  const escaped = nickname.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // 점수는 3자리 이상(예: 950). 1~3위처럼 점수가 비공개면 바로 뒤의 짧은 숫자는 다음 행의 순위다.
  const m = text.match(new RegExp(`(\\d+)\\s+${escaped}(?:\\s+(\\d{3,}))?(?=\\s|$)`));
  return m ? { rank: Number(m[1]), score: m[2] != null ? Number(m[2]) : null } : null;
}

// 시간의 숫자판 결과 문구에서 사이트가 기록한 소요 시간과 오답 수를 읽는다. 예) "14.3초 · 오답 0회"
function parseNumbersResult(text) {
  const m = (text || '').match(/([0-9]+(?:\.[0-9]+)?)\s*초\s*·\s*오답\s*([0-9]+)\s*회/);
  return m ? { seconds: Number(m[1]), wrong: Number(m[2]) } : null;
}

function parseDroplets(text) {
  const m = (text || '').match(/(?:내 물방울\s*|^|\s)([0-9,]+)\s*💧/);
  return m ? Number(m[1].replace(/,/g, '')) : null;
}

// ── 입장: 선물 상자 카드의 버튼(입장하기/다시 입장하기/재도전)을 눌러 "시작" 화면까지 간다 ──
async function enterGame(page, roomUrl, title, log = console.log) {
  await page.goto(roomUrl, { waitUntil: 'networkidle', timeout: 45000 });
  await page.waitForTimeout(4000);
  const startBtn = page.getByRole('button', { name: START_RE }).first();
  if (await waitFor(() => startBtn.isVisible().catch(() => false), 1200, 150)) {
    log(`[${title}] 이미 시작 화면입니다.`);
    return startBtn;
  }

  const dialogListener = async dialog => { log(`대화상자: ${dialog.message()}`); await dialog.accept().catch(() => {}); };
  page.on('dialog', dialogListener);
  try {
    // 카드(버튼이 하나뿐인 가장 큰 조상)의 글에 title이 들어 있고 입장/재도전 버튼인 것을 찾는다.
    const label = await page.evaluate(title => {
      document.querySelectorAll('[data-room-entry]').forEach(el => el.removeAttribute('data-room-entry'));
      const norm = s => (s || '').replace(/\s+/g, ' ').trim();
      for (const b of document.querySelectorAll('button')) {
        const text = norm(b.innerText);
        if (!/입장|재도전/.test(text)) continue;
        let card = b;
        while (card.parentElement && card.parentElement.querySelectorAll('button').length === 1) card = card.parentElement;
        if (norm(card.innerText).includes(title)) { b.setAttribute('data-room-entry', '1'); return text; }
      }
      return null;
    }, title);
    if (!label) throw new Error(`ROOM_NO_ENTRY: "${title}" 상자의 입장/재도전 버튼을 찾지 못했습니다.`);
    log(`[${title}] 버튼 클릭: "${label}"`);
    await page.locator('[data-room-entry]').first().click();

    if (/재도전/.test(label)) {
      const confirmText = page.getByText('재도전하시겠어요');
      if (await waitFor(() => confirmText.isVisible().catch(() => false), 4000, 200)) {
        log(`[${title}] 재도전 확인창 → "재도전" 확인 (물방울 10 차감)`);
        await page.getByRole('button', { name: '재도전', exact: true }).click({ timeout: 5000 });
      }
    }
    const ready = await waitFor(() => startBtn.isVisible().catch(() => false), 10000, 200);
    if (!ready) {
      log(`[debug] ${clip(await page.locator('body').innerText(), 700)}`);
      throw new Error(`ROOM_NO_START: [${title}] 시작 화면을 찾지 못했습니다.`);
    }
    return startBtn;
  } finally {
    page.off('dialog', dialogListener);
  }
}

// ── 초침 멈추기: 정확히 10초에 멈춘다 ──
async function playStopwatch(page, { log = console.log, offsetMs = 0, targetMs = 10000 } = {}) {
  const startBtn = page.getByRole('button', { name: START_RE }).first();
  // 시작 버튼의 클릭 시각(__t0)과, '멈추기' 버튼이 화면에 처음 나타난 시각(__tShown)을 페이지 안에서 기록해 둔다.
  // 사이트의 시계는 시작 요청의 응답이 온 뒤(클릭 약 200ms 뒤)에 시작되므로, 기준은 __tShown(없으면 __t0)이다.
  await page.evaluate(() => {
    window.__t0 = null;
    window.__tShown = null;
    const hasStop = () => [...document.querySelectorAll('button')].some(x => /멈추기|정지|스톱|STOP/i.test((x.innerText || '').replace(/\s+/g, ' ').trim()));
    const check = () => { if (window.__tShown == null && window.__t0 != null && hasStop()) window.__tShown = performance.now(); };
    new MutationObserver(check).observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true });
    const b = [...document.querySelectorAll('button')].find(x => /^(게임 )?시작$/.test((x.innerText || '').replace(/\s+/g, ' ').trim()));
    b.addEventListener('click', () => { window.__t0 = performance.now(); }, { capture: true, once: true });
  });
  await startBtn.click();
  log('"시작" 클릭');

  // 페이지 안에서 t0 + 10초에 맞춰 '멈추기' 이벤트를 발생시킨다 (setTimeout 후 마지막 수십 ms는 busy-wait).
  const timing = await page.evaluate(async ({ offsetMs, targetMs }) => {
    const sleepMs = ms => new Promise(r => setTimeout(r, ms));
    const findStop = () => [...document.querySelectorAll('button')].find(b => /멈추기|정지|스톱|STOP/i.test((b.innerText || '').replace(/\s+/g, ' ').trim()));
    const fire = el => {
      for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']) {
        const Ctor = type.startsWith('pointer') ? PointerEvent : MouseEvent;
        el.dispatchEvent(new Ctor(type, { bubbles: true, cancelable: true, view: window, button: 0, pointerType: 'mouse' }));
      }
    };
    const guard = performance.now() + 3000;
    while (window.__t0 == null && performance.now() < guard) await sleepMs(5);
    if (window.__t0 == null) return { error: 'start-not-registered' };
    const t0 = window.__t0;
    // 멈추기 버튼이 나타날 때까지 기다린다 (최대 3초). 나타난 시각이 사이트 시계의 시작과 거의 같다.
    while (window.__tShown == null && performance.now() < t0 + 3000) { if (findStop() && window.__tShown == null) window.__tShown = performance.now(); await sleepMs(2); }
    const stopSeen = window.__tShown != null;
    const ref = stopSeen ? window.__tShown : t0;
    const target = ref + targetMs + offsetMs;
    const wait = target - performance.now() - 40;
    if (wait > 0) await sleepMs(wait);
    while (performance.now() < target) { /* busy-wait */ }
    const stopBtn = findStop();
    const firedAt = performance.now();
    if (!stopBtn) return { error: 'stop-button-missing', stopSeen, t0, firedAt };
    fire(stopBtn);
    return { startToShownMs: stopSeen ? Math.round((window.__tShown - t0) * 10) / 10 : null, elapsedFromRefMs: Math.round((firedAt - ref) * 10) / 10, offsetMs, stopSeen };
  }, { offsetMs, targetMs });
  log(`멈추기 발사: ${JSON.stringify(timing)}`);
  if (timing.error) throw new Error(`STOPWATCH_${timing.error}`);

  await sleep(2000);
  const text = await page.locator('body').innerText();
  const lines = text.split('\n').map(l => l.trim()).filter(Boolean).filter(l => /오차|점수|초|최고|기록|순위/.test(l)).slice(0, 12);
  log(`결과 화면: ${lines.join(' | ')}`);
  return { timing, lines };
}

// ── 시간의 숫자판: 1~25를 순서대로 터치 ──
// totalSeconds: 숫자판이 나타난 시각부터 마지막(25) 터치까지 걸리는 목표 시간(초). 터치를 이 시간에 걸쳐 일정 간격으로 나눈다.
// (0.2초 만에 끝낸 기록은 사이트에서 0점 처리되었다. 점수는 13초까지 감점 없음, 이후 0.25초당 -1점, 오답 1회당 -10점.)
async function playNumbers(page, { log = console.log, cellCount = 25, totalSeconds = 14.5 } = {}) {
  if (!(totalSeconds >= 5 && totalSeconds <= 30)) throw new Error(`NUMBERS_BAD_SECONDS: 목표 시간은 5~30초여야 합니다 (받은 값: ${totalSeconds}).`);
  const startBtn = page.getByRole('button', { name: START_RE }).first();
  await startBtn.click();
  const t0 = Date.now();
  log('"게임 시작" 클릭');
  if (!(await waitFor(() => markBoard(page, cellCount), 10000, 80))) {
    log(`[debug] ${clip(await page.locator('body').innerText(), 700)}`);
    throw new Error(`NUMBERS_NO_BOARD: ${cellCount}칸 숫자판을 찾지 못했습니다.`);
  }
  const tBoard = Date.now(); // 사이트 시계는 숫자판이 나타날 즈음 시작한다
  log(`숫자판 발견 (시작 후 ${tBoard - t0}ms) → 목표 ${totalSeconds}초에 걸쳐 터치`);
  const firstOffsetMs = 300;
  const intervalMs = (totalSeconds * 1000 - firstOffsetMs) / (cellCount - 1);

  const locate = n => page.evaluate(({ attr, n }) => {
    const board = document.querySelector(`[${attr}]`);
    if (!board) return null;
    for (const cell of board.children) {
      if ((cell.textContent || '').replace(/\s+/g, '').trim() === String(n)) {
        const r = cell.getBoundingClientRect();
        if (r.width > 0 && r.height > 0) return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      }
    }
    return null;
  }, { attr: 'data-memory-board', n });

  for (let n = 1; n <= cellCount; n++) {
    // n번째 터치는 숫자판 등장 후 firstOffsetMs + (n-1)*intervalMs 에 맞춘다 (절대 시각 기준이라 오차가 누적되지 않음)
    const due = tBoard + firstOffsetMs + (n - 1) * intervalMs;
    if (due > Date.now()) await sleep(due - Date.now());
    const pos = await waitFor(() => locate(n), n === 1 ? 8000 : 3000, 15);
    if (!pos) {
      log(`[debug] ${clip(await page.locator('body').innerText(), 500)}`);
      throw new Error(`NUMBERS_CELL_MISSING: ${n}번 칸을 찾지 못했습니다.`);
    }
    await page.mouse.click(pos.x, pos.y);
  }
  const seconds = ((Date.now() - tBoard) / 1000).toFixed(2);
  log(`1~${cellCount} 터치 완료 (숫자판 등장 후 ${seconds}초, 목표 ${totalSeconds}초)`);

  await sleep(2000);
  const text = await page.locator('body').innerText();
  const lines = text.split('\n').map(l => l.trim()).filter(Boolean).filter(l => /점수|초|잘못|최고|기록|순위|감점/.test(l)).slice(0, 12);
  log(`결과 화면: ${lines.join(' | ')}`);
  // 사이트가 표시한 소요 시간(예: "14.3초 · 오답 0회")을 읽어 요청한 범위(목표 ±1초) 안인지 확인한다.
  const shown = parseNumbersResult(lines.join(' '));
  if (shown) {
    const ok = Math.abs(shown.seconds - totalSeconds) <= 1;
    log(`사이트 표시 소요 시간: ${shown.seconds}초, 오답 ${shown.wrong}회 ${ok ? '(목표 범위 이내)' : '(⚠️ 목표 범위를 벗어남)'}`);
  }
  return { seconds: Number(seconds), shown, lines };
}

const GAMES = {
  memory: { title: '기억의 조각', tab: '기억의 조각' },
  stopwatch: { title: '초침 멈추기', tab: '초침 멈추기' },
  numbers: { title: '시간의 숫자판', tab: '시간의 숫자판' },
};

async function getRank(page, siteUrl, tab, nickname, log) {
  await page.goto(`${siteUrl}time-room/3?view=ranking`, { waitUntil: 'networkidle', timeout: 45000 });
  await page.waitForTimeout(3500);
  const text = await readRankingTab(page, tab);
  const droplets = parseDroplets(text);
  const mine = parseMyRank(text, nickname);
  log(`[랭킹 ${tab}] 내 순위: ${mine ? `${mine.rank}위 (${mine.score ?? '점수 비공개'})` : '아직 없음'}, 물방울 ${droplets}`);
  return { mine, droplets, text };
}

async function runTimeRoomGame(page, siteUrl, game, { attempts = 1, targetRank = null, nickname = '칩헤드나', log = console.log, stopwatchOffsetMs = 0, numbersSeconds = 14.5 } = {}) {
  const cfg = GAMES[game];
  if (!cfg) throw new Error(`알 수 없는 게임: ${game}`);
  const roomUrl = `${siteUrl}time-room/3`;
  attempts = Math.max(1, Math.min(Number(attempts) || 1, 10)); // 안전 상한 10회

  let rank = await getRank(page, siteUrl, cfg.tab, nickname, log);
  if (targetRank && rank.mine && rank.mine.rank <= targetRank) {
    log(`이미 목표(${targetRank}위 이내)를 달성했습니다. 도전하지 않습니다.`);
    return { skipped: true, rank };
  }
  const dropletsStart = rank.droplets;

  for (let attempt = 1; attempt <= attempts; attempt++) {
    log(`===== ${cfg.title} 도전 ${attempt}/${attempts} =====`);
    const startBtn = await enterGame(page, roomUrl, cfg.title, log);
    if (game === 'memory') await playMemoryGame(page, { entered: true, log });
    else if (game === 'stopwatch') await playStopwatch(page, { log, offsetMs: stopwatchOffsetMs });
    else await playNumbers(page, { log, totalSeconds: numbersSeconds });
    await sleep(1500);
    rank = await getRank(page, siteUrl, cfg.tab, nickname, log);
    if (targetRank && rank.mine && rank.mine.rank <= targetRank) {
      log(`목표 달성: ${rank.mine.rank}위 (목표 ${targetRank}위 이내). 도전을 멈춥니다.`);
      break;
    }
    if (attempt < attempts) log(`목표(${targetRank ?? '없음'}위) 미달 → 재도전 (물방울 10 소모)`);
  }
  log(`요약: 물방울 ${dropletsStart} → ${rank.droplets}, 최종 ${cfg.title} 순위 ${rank.mine ? rank.mine.rank + '위' : '없음'}`);
  return { rank };
}

module.exports = { runTimeRoomGame, enterGame, playStopwatch, playNumbers, parseMyRank, parseDroplets, parseNumbersResult, START_RE };
