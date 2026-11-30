// 시간의 방 "기억의 조각" (4x4 카드 짝 맞추기) 자동 플레이.
// 사람처럼 카드를 직접 눌러 뒤집고, 뒤집어서 '화면에 보인' 그림만 기억해 짝을 찾는다.
//
// 전략(표준 기억 전략):
//   1) 이미 본 카드 중 짝이 확인된 쌍이 있으면 그 쌍을 먼저 맞춘다.
//   2) 없으면 안 본 카드 A를 뒤집는다. A의 짝을 이미 봤다면 그 카드를 눌러 맞춘다.
//   3) 짝을 못 찾으면 안 본 카드 B를 뒤집는다. 같으면 성공, 다르면 둘 다 기억하고 다음 턴으로.
// 적은 시도 + 빠른 시간이 점수이므로 불필요한 대기는 두지 않는다.

const BOARD_ATTR = 'data-memory-board';

// ── 순수 로직: 다음에 눌러야 할 카드를 고른다 (단위 테스트 가능) ──
// faces: 카드별로 지금까지 본 그림 키(없으면 null), matched: 이미 맞춘 인덱스 Set
function findKnownPair(faces, matched) {
  const seen = new Map(); // key -> index
  for (let i = 0; i < faces.length; i++) {
    if (matched.has(i) || faces[i] == null) continue;
    if (seen.has(faces[i])) return [seen.get(faces[i]), i];
    seen.set(faces[i], i);
  }
  return null;
}

function findMatchFor(index, faces, matched) {
  for (let i = 0; i < faces.length; i++) {
    if (i !== index && !matched.has(i) && faces[i] != null && faces[i] === faces[index]) return i;
  }
  return -1;
}

function firstUnseen(faces, matched, exclude = -1) {
  for (let i = 0; i < faces.length; i++) {
    if (i !== exclude && !matched.has(i) && faces[i] == null) return i;
  }
  return -1;
}

// ── 브라우저 쪽 헬퍼 ──
async function markBoard(page, cardCount) {
  // 같은 부모 아래 카드가 정확히 cardCount개이고 모두 눈에 보이는 컨테이너를 카드판으로 본다.
  return page.evaluate(({ attr, cardCount }) => {
    document.querySelectorAll(`[${attr}]`).forEach(el => el.removeAttribute(attr));
    const visible = el => {
      const r = el.getBoundingClientRect();
      return r.width > 20 && r.height > 20;
    };
    const candidates = [...document.querySelectorAll('*')].filter(el =>
      !(el instanceof SVGElement) && el.tagName !== 'HEAD' && !el.closest('[aria-hidden="true"]') &&
      el.children.length === cardCount && [...el.children].every(visible)
    );
    if (candidates.length === 0) return false;
    candidates[0].setAttribute(attr, '1');
    return true;
  }, { attr: BOARD_ATTR, cardCount });
}

function cardLocator(page, index) {
  return page.locator(`[${BOARD_ATTR}] > *`).nth(index);
}

// state: 뒤집힘 여부를 감지하기 위한 DOM 전체 문자열, ident: 카드 그림 식별 키
async function readCard(page, index) {
  return cardLocator(page, index).evaluate(el => {
    const text = (el.innerText || '').replace(/\s+/g, ' ').trim();
    const imgs = [...el.querySelectorAll('img')].map(i => `${i.currentSrc || i.src}|${i.alt}`).join(',');
    const svgs = [...el.querySelectorAll('svg')].map(s => s.innerHTML).join(',');
    return { state: el.outerHTML, ident: [text, imgs, svgs].join('¦') };
  });
}

async function readAllStates(page, cardCount) {
  return page.evaluate(({ attr, cardCount }) => {
    const board = document.querySelector(`[${attr}]`);
    return board ? [...board.children].slice(0, cardCount).map(el => el.outerHTML) : [];
  }, { attr: BOARD_ATTR, cardCount });
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function waitFor(fn, timeoutMs, pollMs = 50) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await fn();
    if (value) return value;
    if (Date.now() >= deadline) return null;
    await sleep(pollMs);
  }
}

async function dumpBoardForDebug(page, label) {
  const info = await page.evaluate(attr => {
    const clip = (s, n) => (s || '').replace(/\s+/g, ' ').trim().slice(0, n);
    const board = document.querySelector(`[${attr}]`);
    return {
      bodyText: clip(document.body.innerText, 800),
      boardChildren: board ? [...board.children].slice(0, 3).map(c => clip(c.outerHTML, 600)) : null,
    };
  }, BOARD_ATTR).catch(() => ({}));
  console.log(`[debug:${label}]`, JSON.stringify(info, null, 2));
}

// ── 메인: 재도전을 누르고 한 판을 끝까지 플레이한다 ──
async function playMemoryGame(page, options = {}) {
  const {
    startText = '재도전',
    cardCount = 16,
    maxFlips = 80,
    gameTimeoutMs = 120000,
    log = console.log,
  } = options;

  const gameStartBtn = page.getByRole('button', { name: '게임 시작', exact: true });
  const dialogListener = async dialog => {
    log(`대화상자: ${dialog.message()}`);
    await dialog.accept().catch(() => {});
  };
  page.on('dialog', dialogListener);
  let startedAt = Date.now();

  try {
    // 이미 "게임 시작" 화면이 열려 있으면(이전 재도전 직후) 재도전 없이, 즉 물방울을 또 쓰지 않고 시작한다.
    // options.entered: 호출자가 이미 "게임 시작" 화면까지 입장시켜 둔 경우(time-room-play.js의 enterGame)
    let ready = options.entered ? true : await waitFor(() => gameStartBtn.isVisible().catch(() => false), 1500, 150);
    // 이전에 재도전을 이미 결제한 상태라면 버튼이 "다시 입장하기"로 바뀐다(추가 물방울 없이 시작 화면으로 복귀).
    const reenterBtn = page.getByRole('button', { name: '다시 입장하기' }).first();
    if (ready) {
      log('이미 "게임 시작" 화면이 열려 있습니다. 재도전 없이 바로 시작합니다.');
    } else if (await reenterBtn.isVisible().catch(() => false)) {
      log('"다시 입장하기" 버튼 발견 → 재도전(물방울 차감) 없이 이어서 입장합니다.');
      await reenterBtn.click();
      ready = await waitFor(() => gameStartBtn.isVisible().catch(() => false), 10000, 200);
    } else {
      // 재도전 (물방울이 차감된다)
      const startBtn = page.locator(`button:has-text("${startText}")`).first();
      await startBtn.waitFor({ state: 'visible', timeout: 15000 });
      log(`시작 버튼 클릭: "${(await startBtn.innerText()).replace(/\s+/g, ' ').trim()}"`);
      await startBtn.click();

      // 재도전은 "재도전하시겠어요? 💧10 물방울이 차감됩니다" 확인창([취소] [재도전])을 먼저 띄운다.
      // 확인창의 '재도전' 버튼(이름이 정확히 '재도전'인 버튼)을 눌러야 게임 시작 화면으로 넘어간다.
      const confirmText = page.getByText('재도전하시겠어요');
      if (await waitFor(() => confirmText.isVisible().catch(() => false), 4000, 200)) {
        log('재도전 확인창 발견 → 확인창의 "재도전" 버튼을 누릅니다 (물방울 차감)');
        await page.getByRole('button', { name: startText, exact: true }).click({ timeout: 5000 });
      }
      ready = await waitFor(() => gameStartBtn.isVisible().catch(() => false), 10000, 200);
    }

    if (!ready) {
      await dumpBoardForDebug(page, 'no-start-screen');
      throw new Error('MEMORY_NO_START: "게임 시작" 화면을 찾지 못했습니다.');
    }
    // "게임 시작"을 누르면 시간이 흐르기 시작한다. 이후 지연을 최소화한다.
    startedAt = Date.now();
    await gameStartBtn.click();
    log('"게임 시작" 클릭');

    const boardFound = await waitFor(() => markBoard(page, cardCount), 12000, 100);
    if (!boardFound) {
      await dumpBoardForDebug(page, 'no-board');
      throw new Error(`MEMORY_NO_BOARD: ${startText}을 눌렀지만 ${cardCount}장의 카드판을 찾지 못했습니다.`);
    }
    await sleep(120); // 카드 배치 애니메이션 대기
    log(`카드판 발견: ${cardCount}장 (게임 시작 후 ${Date.now() - startedAt}ms)`);

    // 뒤집기 전(뒷면) 상태를 기록해 두면 '뒤집힘/다시 덮임'을 구분할 수 있다.
    const rest = await readAllStates(page, cardCount);
    if (rest.length !== cardCount) throw new Error('MEMORY_BOARD_CHANGED: 카드판 상태를 읽지 못했습니다.');

    const faces = Array(cardCount).fill(null);
    const matched = new Set();
    let flips = 0;
    let turns = 0;

    const flip = async index => {
      if (++flips > maxFlips) throw new Error(`MEMORY_TOO_MANY_FLIPS: ${maxFlips}번을 넘겨 중단합니다.`);
      if (Date.now() - startedAt > gameTimeoutMs) throw new Error('MEMORY_TIMEOUT: 제한 시간을 넘겨 중단합니다.');
      // 게임이 애니메이션 중 입력을 잠그는 경우(직전 쌍 판정 등)를 위해, 반응이 없으면 잠시 뒤 다시 누른다.
      let changed = false;
      for (let attempt = 0; attempt < 12 && !changed; attempt++) {
        await cardLocator(page, index).click({ timeout: 5000 });
        changed = !!(await waitFor(async () => (await readCard(page, index)).state !== rest[index], 250, 25));
        if (!changed) await sleep(60);
      }
      if (!changed) {
        await dumpBoardForDebug(page, 'flip-no-change');
        throw new Error(`MEMORY_FLIP_FAILED: ${index + 1}번 카드를 눌렀지만 화면 변화가 없습니다.`);
      }
      await sleep(30);
      const { ident } = await readCard(page, index);
      return ident;
    };

    const settle = async indices => {
      // 틀린 쌍은 다시 덮일 때까지 기다린다.
      await waitFor(async () => {
        for (const i of indices) if ((await readCard(page, i)).state !== rest[i]) return false;
        return true;
      }, 4000, 30);
    };

    while (matched.size < cardCount) {
      turns++;
      let pair = findKnownPair(faces, matched);
      if (pair) {
        const [a, b] = pair;
        await flip(a);
        await flip(b);
        matched.add(a); matched.add(b);
        log(`턴 ${turns}: 기억한 쌍 ${a + 1}·${b + 1} 성공 (${matched.size / 2}/${cardCount / 2})`);
        continue;
      }

      const a = firstUnseen(faces, matched);
      if (a < 0) throw new Error('MEMORY_STUCK: 더 뒤집을 새 카드가 없습니다. 그림 식별에 문제가 있을 수 있습니다.');
      faces[a] = await flip(a);

      const known = findMatchFor(a, faces, matched);
      if (known >= 0) {
        await flip(known);
        matched.add(a); matched.add(known);
        log(`턴 ${turns}: ${a + 1}번의 짝 ${known + 1}번을 기억해 성공 (${matched.size / 2}/${cardCount / 2})`);
        continue;
      }

      const b = firstUnseen(faces, matched, a);
      if (b < 0) throw new Error('MEMORY_STUCK: 두 번째로 뒤집을 새 카드가 없습니다.');
      faces[b] = await flip(b);
      if (faces[b] === faces[a]) {
        matched.add(a); matched.add(b);
        log(`턴 ${turns}: ${a + 1}·${b + 1} 우연히 성공 (${matched.size / 2}/${cardCount / 2})`);
      } else {
        log(`턴 ${turns}: ${a + 1}·${b + 1} 실패 (기억해 둠)`);
        await settle([a, b]);
      }
    }

    // 결과 화면 읽기
    await sleep(1500);
    const resultText = await page.locator('body').innerText();
    const seconds = ((Date.now() - startedAt) / 1000).toFixed(1);
    log(`모든 카드 완료: ${turns}턴, 뒤집기 ${flips}회, 약 ${seconds}초`);
    const lines = resultText.split('\n').map(s => s.trim()).filter(Boolean);
    const scoreLines = lines.filter(l => /점수|최고|시도|시간|결과|랭킹|획득|물방울/.test(l)).slice(0, 12);
    log(`결과 화면: ${scoreLines.join(' | ')}`);
    return { turns, flips, seconds: Number(seconds), scoreLines };
  } finally {
    page.off('dialog', dialogListener);
  }
}

module.exports = { playMemoryGame, findKnownPair, findMatchFor, firstUnseen, markBoard };
