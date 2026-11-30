// 시간의 방 공통 기능: 선물 상자 화면 점검, 랭킹 읽기.
// (게임별 플레이 로직은 memory-game.js, stopwatch-game.js, numbers-game.js)

const clip = (s, n) => (s || '').replace(/\s+/g, ' ').trim().slice(0, n);

// 선물 상자 목록(제목·버튼)을 읽는다. 물방울을 쓰는 동작은 하지 않는다.
async function readBoxes(page) {
  return page.evaluate(() => {
    const clipText = (s, n) => (s || '').replace(/\s+/g, ' ').trim().slice(0, n);
    const buttons = [...document.querySelectorAll('button')].filter(b => {
      const r = b.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    });
    return buttons.map(b => {
      // 버튼에서 위로 올라가며 버튼이 이 하나뿐인 가장 큰 조상 = 상자 카드
      let card = b;
      while (card.parentElement && card.parentElement.querySelectorAll('button').length === 1) card = card.parentElement;
      return { button: clipText(b.innerText, 40), disabled: b.disabled === true, card: clipText(card.innerText, 160) };
    });
  });
}

// 랭킹 화면(탭별)을 읽는다. 탭 클릭은 물방울과 무관하다.
async function readRanking(page, siteUrl, log = console.log) {
  await page.goto(`${siteUrl}time-room/3?view=ranking`, { waitUntil: 'networkidle', timeout: 45000 });
  await page.waitForTimeout(4000);
  const result = {};
  const tabNames = await page.evaluate(() =>
    [...document.querySelectorAll('button, [role="tab"]')]
      .map(el => (el.innerText || '').replace(/\s+/g, ' ').trim())
      .filter(t => t && t.length <= 20)
  );
  log(`랭킹 화면 버튼/탭: ${JSON.stringify(tabNames)}`);
  result.tabs = tabNames;
  result.initial = clip(await page.locator('body').innerText(), 900);
  log(`랭킹 화면(처음): ${result.initial}`);
  return result;
}

// 탭 하나를 눌러 그 게임의 랭킹 텍스트를 반환한다.
async function readRankingTab(page, tabText) {
  const tab = page.locator('button, [role="tab"]').filter({ hasText: tabText }).first();
  if (!(await tab.isVisible().catch(() => false))) return null;
  await tab.click();
  await page.waitForTimeout(1500);
  return clip(await page.locator('body').innerText(), 900);
}

async function handleTimeRoomInfo(page, siteUrl, log = console.log) {
  await page.goto(`${siteUrl}time-room/3`, { waitUntil: 'networkidle', timeout: 45000 });
  await page.waitForTimeout(5000);
  log(`선물 상자 화면: ${clip(await page.locator('body').innerText(), 1400)}`);
  const boxes = await readBoxes(page);
  log(`선물 상자 버튼: ${JSON.stringify(boxes, null, 1)}`);

  const ranking = await readRanking(page, siteUrl, log);
  for (const name of ['기억의 조각', '초침 멈추기', '시간의 숫자판']) {
    const text = await readRankingTab(page, name);
    log(`랭킹 탭 [${name}]: ${text}`);
  }
  return { boxes, ranking };
}

module.exports = { readBoxes, readRanking, readRankingTab, handleTimeRoomInfo, clip };
