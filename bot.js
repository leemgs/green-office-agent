const { chromium } = require('playwright-extra');
const stealth = require('puppeteer-extra-plugin-stealth')();
chromium.use(stealth);

require('dotenv').config();

const SITE_URL = process.env.SITE_URL || 'https://green-office.uk/';
const USER_ID = process.env.USER_ID;
const USER_PASSWORD = process.env.USER_PASSWORD;

function summarizeResponseBody(body) {
  if (!body) return '';

  const text = typeof body === 'string' ? body : JSON.stringify(body);
  return text.replace(/\s+/g, ' ').trim().slice(0, 500);
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// 연중 주차(week-of-year) 번호. 월·수·금 포스팅이 목록을 매주 순서대로 순환하도록
// 인덱스를 정하는 데 사용된다 (list[getWeekOfYear(...) % list.length]).
function getWeekOfYear(kstDate) {
  const startOfYear = new Date(kstDate.getFullYear(), 0, 1);
  return Math.floor((kstDate - startOfYear) / (7 * 24 * 60 * 60 * 1000));
}

// 현재 시각을 KST 벽시계(wall-clock) 기준 Date로 반환한다.
// (반환된 Date의 getDay()/getHours()가 한국 시간 기준 값이 되도록 변환)
function getKstNow() {
  return new Date(new Date().toLocaleString('en-US', { timeZone: 'Asia/Seoul' }));
}

// 출석 가능 시간대(평일 06:00~11:00 KST) 안인지 판별한다. (순수 함수 → 단위 테스트 가능)
// 사이트가 이 창 밖에서는 "출석 가능 시간은 평일 오전 6시~11시입니다"로 거부한다.
// 11:00 정각은 경계 거부 위험이 있어 제외([06:00, 11:00)).
function isWithinAttendanceWindow(kstDate) {
  const day = kstDate.getDay();     // 0:일 ~ 6:토
  const hour = kstDate.getHours();  // KST 기준 0~23
  const isWeekday = day >= 1 && day <= 5;
  return isWeekday && hour >= 6 && hour < 11;
}

// KST Date를 "HH:MM" 문자열로 포맷한다. (로그 표기용)
function formatKstHm(kstDate) {
  const hh = String(kstDate.getHours()).padStart(2, '0');
  const mm = String(kstDate.getMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

// KST Date를 "YYYY-MM-DD" 문자열로 포맷한다. (data/holidays.json의 키 형식)
function formatKstDate(kstDate) {
  const yyyy = kstDate.getFullYear();
  const mm = String(kstDate.getMonth() + 1).padStart(2, '0');
  const dd = String(kstDate.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

// data/holidays.json({ "YYYY-MM-DD": "공휴일 이름" })을 읽는다.
// 파일이 없거나 깨져 있으면 빈 목록으로 처리하고 경고만 남긴다(출석 자체를 막지는 않음).
function loadHolidays() {
  const fs = require('fs');
  const path = require('path');
  const holidaysFile = path.join(__dirname, 'data', 'holidays.json');
  try {
    return JSON.parse(fs.readFileSync(holidaysFile, 'utf8'));
  } catch (err) {
    console.warn(`holidays.json을 읽지 못했습니다(${err.message}). 공휴일 건너뛰기 없이 진행합니다.`);
    return {};
  }
}

// data/coworker-rotation.json({ anchorDate, anchorName })을 읽는다. 동료 칭찬 순번의 기준점.
function loadCoworkerRotation() {
  const fs = require('fs');
  const path = require('path');
  const rotationFile = path.join(__dirname, 'data', 'coworker-rotation.json');
  try {
    return JSON.parse(fs.readFileSync(rotationFile, 'utf8'));
  } catch (err) {
    console.warn(`coworker-rotation.json을 읽지 못했습니다(${err.message}). 목록 첫 사람을 기준으로 합니다.`);
    return { anchorDate: null, anchorName: null };
  }
}

// 해당 날짜가 공휴일이면 이름을, 아니면 null을 반환한다. (순수 함수 → 단위 테스트 가능)
function getHolidayName(kstDate, holidays) {
  return (holidays && holidays[formatKstDate(kstDate)]) || null;
}

// 공휴일 목록에 해당 연도 데이터가 하나라도 있는지 확인한다. (연도별 갱신 누락 감지용)
function hasHolidayDataForYear(year, holidays) {
  return Object.keys(holidays || {}).some(date => date.startsWith(`${year}-`));
}

// 법정 공휴일(대체공휴일·선거일 포함)이면 건너뛸 이유를, 아니면 null을 반환한다. (순수 함수)
// activity: 로그에 표시할 작업(조사 포함) (예: '출석을', '뽑기 응모를')
function getHolidaySkipReason(kstDate, holidays, activity) {
  const holidayName = getHolidayName(kstDate, holidays);
  if (!holidayName) return null;
  return `오늘(${formatKstDate(kstDate)})은 공휴일(${holidayName})이므로 ${activity} 시도하지 않습니다.`;
}

// 공휴일에 건너뛰는 실행 모드와 로그에 표시할 작업 이름(조사 포함).
const HOLIDAY_SKIP_ACTIVITIES = {
  attendance: '출석을',
  lottery: '뽑기 응모를',
  post: '포스팅을',
};

// 출석 실행 계획을 세운다. (순수 함수 → 단위 테스트 가능)
// GitHub Actions 예약 실행은 수 시간씩 지연될 수 있어(2026-11 기준 3~9시간 관측), 출석 창
// (평일 06:00~11:00 KST)보다 훨씬 이른 시각부터 여러 번 예약하고, 창이 열리기 전에 시작된
// 실행은 06:00까지 기다렸다가 출석한다.
//   - skip:   공휴일·주말 → 출석하지 않음
//   - wait:   평일 06:00 이전 → waitMs 만큼 기다린 뒤 다시 판단
//   - run:    평일 06:00~10:59 → 바로 출석
//   - missed: 평일 11:00 이후 → 오늘 출석을 놓침 (워크플로우가 '오늘 출석 완료' 기록이 없을 때만
//             봇을 실행하므로, 이 경우는 실제 누락이다 → 알림 대상)
const ATTENDANCE_WAIT_UNTIL = { hour: 6, minute: 0, second: 30 }; // 창 열림 직후(경계 거부 방지 30초 여유)
const ATTENDANCE_MAX_WAIT_MS = 5.5 * 60 * 60 * 1000; // GitHub 작업 최대 6시간 안에서 대기 상한

function planAttendance(kstDate, holidays) {
  const holidayReason = getHolidaySkipReason(kstDate, holidays, HOLIDAY_SKIP_ACTIVITIES.attendance);
  if (holidayReason) return { action: 'skip', message: holidayReason };

  const day = kstDate.getDay();
  if (day === 0 || day === 6) {
    return { action: 'skip', message: `오늘(${formatKstDate(kstDate)})은 주말이므로 출석을 시도하지 않습니다.` };
  }

  const hour = kstDate.getHours();
  if (hour < 6) {
    const openAt = new Date(kstDate.getTime());
    openAt.setHours(ATTENDANCE_WAIT_UNTIL.hour, ATTENDANCE_WAIT_UNTIL.minute, ATTENDANCE_WAIT_UNTIL.second, 0);
    const waitMs = openAt.getTime() - kstDate.getTime();
    if (waitMs > ATTENDANCE_MAX_WAIT_MS) {
      return {
        action: 'skip',
        message: `현재 KST ${formatKstHm(kstDate)}: 출석 창(06:00)까지 너무 많이 남아 이번 실행은 건너뜁니다. (이후 예약 실행이 처리)`,
      };
    }
    return {
      action: 'wait',
      waitMs,
      message: `현재 KST ${formatKstHm(kstDate)}: 출석 창이 열리는 06:00까지 약 ${Math.ceil(waitMs / 60000)}분 기다린 뒤 출석합니다.`,
    };
  }

  if (hour < 11) return { action: 'run', message: `현재 KST ${formatKstHm(kstDate)}: 출석 가능 시간입니다.` };

  return {
    action: 'missed',
    message:
      `ATTENDANCE_MISSED: 오늘(${formatKstDate(kstDate)}) 출석을 놓쳤습니다. 현재 KST ${formatKstHm(kstDate)}로 ` +
      `출석 가능 시간(평일 06:00~11:00)이 지났고, 오늘 출석 완료 기록이 없습니다. ` +
      `(GitHub Actions 예약 실행이 창 안에 시작되지 못함)`,
  };
}

// ── 동료 칭찬 순번 ──
// 매주 금요일 동료 칭찬은 data/coworkers.txt를 순서대로 한 명씩 돈다.
// 과거에는 연중 주차(week-of-year)로 골라서 (1) 공휴일 금요일에 포스팅을 건너뛰면 그 주 차례인
// 동료가 영영 빠지고, (2) 매년 1월 주차가 0으로 돌아가며 목록 뒷부분 동료들이 빠졌다.
// 그래서 '기준일(anchorDate)에 칭찬한 동료(anchorName)'부터 **실제로 포스팅하는 금요일
// (공휴일이 아닌 금요일)만** 세어 다음 사람을 정한다. 상태 저장 없이 날짜만으로 결정되며,
// 공휴일 금요일은 순번을 소모하지 않으므로 그 주 차례인 동료는 다음 금요일로 넘어간다.

const DAY_MS = 24 * 60 * 60 * 1000;

// KST 벽시계 Date 또는 "YYYY-MM-DD" 문자열을 시간대와 무관한 '일(day) 번호'로 변환한다.
function toDayNumber(dateOrString) {
  if (typeof dateOrString === 'string') {
    const [y, m, d] = dateOrString.split('-').map(Number);
    return Math.round(Date.UTC(y, m - 1, d) / DAY_MS);
  }
  return Math.round(
    Date.UTC(dateOrString.getFullYear(), dateOrString.getMonth(), dateOrString.getDate()) / DAY_MS
  );
}

// 일 번호 → "YYYY-MM-DD"
function dayNumberToIso(dayNumber) {
  return new Date(dayNumber * DAY_MS).toISOString().slice(0, 10);
}

// 공휴일이 아닌 금요일(=동료 칭찬을 실제로 포스팅하는 날)인지
function isPostingFriday(dayNumber, holidays) {
  const isFriday = (dayNumber + 4) % 7 === 5; // 1970-01-01(일 번호 0)은 목요일
  return isFriday && !(holidays && holidays[dayNumberToIso(dayNumber)]);
}

// 기준일에서 대상일까지 '포스팅하는 금요일'이 몇 번 지나갔는지(부호 있음) 센다.
//   대상일이 기준일 이후면 (기준일, 대상일] 구간의 포스팅 금요일 수,
//   이전이면 -(대상일, 기준일] 구간의 포스팅 금요일 수.
function countPostingFridays(anchorDate, kstDate, holidays) {
  const anchor = toDayNumber(anchorDate);
  const target = toDayNumber(kstDate);
  const [from, to, sign] = target >= anchor ? [anchor, target, 1] : [target, anchor, -1];
  let count = 0;
  for (let day = from + 1; day <= to; day++) {
    if (isPostingFriday(day, holidays)) count++;
  }
  return sign * count;
}

// 대상 날짜에 칭찬할 동료를 고른다. (순수 함수 → 단위 테스트 가능)
// rotation: { anchorDate: "YYYY-MM-DD", anchorName: "이름" }
// 기준 동료가 목록에 없으면(이름 변경·삭제) 목록 첫 사람을 기준으로 삼는다.
function pickCoworkerForDate(kstDate, names, holidays, rotation) {
  if (!Array.isArray(names) || names.length === 0) throw new Error('coworkers list is empty.');
  const anchorIndex = Math.max(0, names.indexOf(rotation && rotation.anchorName));
  const anchorDate = (rotation && rotation.anchorDate) || formatKstDate(kstDate);
  const steps = countPostingFridays(anchorDate, kstDate, holidays);
  const index = (((anchorIndex + steps) % names.length) + names.length) % names.length;
  return { name: names[index], index, steps };
}

async function readResponseBody(response) {
  const contentType = response.headers()['content-type'] || '';

  try {
    if (contentType.includes('application/json')) {
      return summarizeResponseBody(await response.json());
    }
    return summarizeResponseBody(await response.text());
  } catch {
    return '';
  }
}

async function getVisibleFormError(page) {
  const selectors = [
    '[role="alert"]',
    '[aria-live="assertive"]',
    '[aria-live="polite"]',
    '.text-red-500',
    '.text-destructive',
    '[class*="error"]',
    '[class*="toast"]',
  ];

  const messages = [];
  for (const selector of selectors) {
    const texts = await page.locator(selector).allInnerTexts().catch(() => []);
    for (const text of texts) {
      const normalized = text.replace(/\s+/g, ' ').trim();
      if (normalized && !messages.includes(normalized)) messages.push(normalized);
    }
  }
  return messages.join(' | ').slice(0, 500);
}

function isAlreadyCompletedMessage(message) {
  return [
    /이미.*(?:작성|등록|보상|참여)/,
    /(?:작성|등록|보상|참여).*이미/,
    /(?:일|주)\s*1회/,
    /(?:오늘|이번\s*주).*1회/,
  ].some(pattern => pattern.test(message));
}

// ── 물방울 뽑기(lottery) 관련 상수·유틸 ──
// data/lottery.json에 등록한 물품의 당첨확률이 임계값(기본 10%) 이상일 때만 자동 응모한다.
// 한 번 응모(뽑기)할 때마다 물방울 30개가 차감된다.
const DEFAULT_LOTTERY_THRESHOLD = 10; // 응모 기준 당첨확률(%). data/lottery.json에서 물품별로 재정의 가능.
const LOTTERY_DRAW_COST = 30; // 1회 뽑기당 차감되는 물방울 수.

// 뽑기 카드 텍스트에서 "당첨확률"의 대표 확률(%)만 추출한다.
// 예) "당첨확률: 4.66% (+2.93%p 보너스)" → 4.66 (괄호 안의 보너스 %p는 무시)
function parseLotteryProbability(text) {
  if (!text) return null;
  const match = text.match(/당첨\s*확률[^0-9]*([0-9]+(?:\.[0-9]+)?)\s*%/);
  return match ? parseFloat(match[1]) : null;
}

// 뽑기 카드 텍스트에서 "재고" 수량을 추출한다. 예) "재고: 2개" → 2
function parseLotteryStock(text) {
  if (!text) return null;
  const match = text.match(/재고[^0-9]*([0-9]+)/);
  return match ? parseInt(match[1], 10) : null;
}

// "오늘 남은 횟수: 3/3" 형태에서 남은/전체 응모 가능 횟수를 추출한다.
function parseRemainingDraws(text) {
  if (!text) return null;
  const match = text.match(/남은\s*횟수[^0-9]*([0-9]+)\s*\/\s*([0-9]+)/);
  if (!match) return null;
  return { remaining: parseInt(match[1], 10), total: parseInt(match[2], 10) };
}

// 뽑기 페이지 상태를 판별한다. (순수 함수 → 단위 테스트 가능)
//   has_cards: 상품 카드가 있음
//   empty:     페이지는 정상("물방울 뽑기" 제목 + "오늘 남은 횟수")인데 상품 카드가 하나도 없음 → 상품 소진
//   broken:    페이지가 정상적으로 표시되지 않음(로그인 풀림·로딩 실패 등) → 오류로 알려야 함
function classifyLotteryPage(bodyText, cardCount) {
  if (cardCount > 0) return 'has_cards';
  const text = bodyText || '';
  return text.includes('물방울 뽑기') && parseRemainingDraws(text) ? 'empty' : 'broken';
}

// 물방울 잔액 부족 등 응모를 더 진행하면 안 되는 안내 메시지인지 판별한다.
function isInsufficientDropletMessage(message) {
  if (!message) return false;
  return [
    /물방울.*부족/,
    /부족.*물방울/,
    /잔액.*부족/,
    /부족.*(?:합니다|해요|함)/,
  ].some(pattern => pattern.test(message));
}

// data/lottery.json 항목(문자열 또는 {name, minProbability})을 표준 형태로 정규화한다.
function normalizeLotteryTargets(rawTargets) {
  if (!Array.isArray(rawTargets)) return [];
  return rawTargets
    .map(entry => {
      if (typeof entry === 'string') {
        return { name: entry.trim(), minProbability: DEFAULT_LOTTERY_THRESHOLD };
      }
      if (entry && typeof entry === 'object' && typeof entry.name === 'string') {
        const min = Number(entry.minProbability);
        return {
          name: entry.name.trim(),
          minProbability: Number.isFinite(min) ? min : DEFAULT_LOTTERY_THRESHOLD,
        };
      }
      return null;
    })
    .filter(target => target && target.name.length > 0);
}

// 페이지에서 수집한 카드 목록[{ index, text }]과 응모 대상 물품을 대조해
// 각 대상의 응모 여부와 사유를 결정한다. (실제 클릭 없이 순수 계산만 수행 → 단위 테스트 가능)
//   - eligible: 당첨확률 >= 기준 → 응모 대상
//   - below_threshold: 당첨확률 < 기준 → 건너뜀
//   - out_of_stock: 재고 0 → 건너뜀
//   - no_probability: 당첨확률을 읽지 못함 → 건너뜀
//   - not_found: 페이지에서 해당 물품 카드를 찾지 못함 → 건너뜀
function planLotteryDraws(cards, targets) {
  const normalized = normalizeLotteryTargets(targets);
  return normalized.map(({ name, minProbability }) => {
    const card = cards.find(c => (c.text || '').includes(name));
    if (!card) return { name, minProbability, status: 'not_found' };

    const probability = parseLotteryProbability(card.text);
    const stock = parseLotteryStock(card.text);
    const base = { name, minProbability, index: card.index, probability, stock };

    if (probability == null) return { ...base, status: 'no_probability' };
    if (stock != null && stock <= 0) return { ...base, status: 'out_of_stock' };
    if (probability >= minProbability) return { ...base, status: 'eligible' };
    return { ...base, status: 'below_threshold' };
  });
}

async function runBot(mode = 'attendance') {
  // ── 사전 점검: 브라우저를 띄우거나 로그인하기 전에 건너뛸지 판단한다 ──
  //   - 출석: 공휴일·주말이면 종료, 06:00 전이면 창이 열릴 때까지 대기, 11:00 이후면 누락으로 실패(알림)
  //   - 뽑기: 공휴일이면 종료 (물방울 소모 없이)
  //   - 포스팅: 공휴일이면 종료 (명언·행복 한마디·동료 칭찬 모두)
  if (mode in HOLIDAY_SKIP_ACTIVITIES) {
    const kstNow = getKstNow();
    const holidays = loadHolidays();
    if (!hasHolidayDataForYear(kstNow.getFullYear(), holidays)) {
      console.warn(
        `⚠️ data/holidays.json에 ${kstNow.getFullYear()}년 공휴일 데이터가 없습니다. ` +
        `공휴일 건너뛰기가 동작하지 않으니 해당 연도 공휴일을 추가해 주세요.`
      );
    }
    if (mode === 'attendance') {
      let plan = planAttendance(kstNow, holidays);
      // 창이 열리기 전에 시작된 실행은 06:00까지 기다린다. (브라우저·로그인은 기다린 뒤에)
      while (plan.action === 'wait') {
        console.log(plan.message);
        await new Promise(resolve => setTimeout(resolve, plan.waitMs));
        plan = planAttendance(getKstNow(), holidays);
      }
      if (plan.action === 'skip') {
        console.log(plan.message);
        return;
      }
      if (plan.action === 'missed') {
        console.error(plan.message);
        throw new Error(plan.message);
      }
      console.log(plan.message);
    } else {
      const skipReason = getHolidaySkipReason(kstNow, holidays, HOLIDAY_SKIP_ACTIVITIES[mode]);
      if (skipReason) {
        console.log(skipReason);
        return;
      }
    }
  }

  console.log(`Starting bot in ${mode} mode with stealth plugin...`);
  const browser = await chromium.launch({ 
    headless: true,
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-blink-features=AutomationControlled']
  });
  const context = await browser.newContext({
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Safari/537.36',
    viewport: { width: 1280, height: 720 },
    deviceScaleFactor: 1,
  });
  const page = await context.newPage();

  try {
    // 1. Login
    if (!USER_ID || !USER_PASSWORD) {
      throw new Error('USER_ID or USER_PASSWORD is not set. Please check your GitHub Secrets or .env file.');
    }

    console.log(`Logging in... (ID length: ${USER_ID.length}, Pass length: ${USER_PASSWORD.length})`);
    await page.goto(`${SITE_URL}login`);
    await page.waitForTimeout(5000); 
    await page.waitForSelector('input[placeholder*="아이디"]');
    
    console.log('Filling ID...');
    await page.fill('input[placeholder*="아이디"]', USER_ID.trim());
    await page.waitForTimeout(500);
    
    console.log('Filling Password...');
    await page.fill('input[placeholder*="비밀번호"]', USER_PASSWORD.trim());
    await page.waitForTimeout(1000);
    
    console.log('Submitting login form via native click...');
    const loginBtn = page.locator('button[type="submit"], button:has-text("로그인")').last();
    await loginBtn.waitFor({ state: 'visible', timeout: 5000 });
    await loginBtn.click({ force: true });
    
    // Wait for redirection
    console.log('Waiting for redirection (15s)...');
    await page.waitForTimeout(15000); 
    
    const currentUrl = page.url();
    const loginBtnVisible = await page.locator('button:has-text("로그인")').isVisible();
    
    if (loginBtnVisible || currentUrl.includes('login')) {
      console.error('Login failed: Still on login page.');
      const pageInfo = await page.evaluate(() => {
        const errorEl = document.querySelector('.text-red-500, [role="alert"], .error-message');
        const errorText = errorEl ? errorEl.innerText.trim() : '';
        const bodyTextSnippet = document.body.innerText.slice(0, 500);
        return { errorText, bodyTextSnippet };
      });

      console.log(`Page Content Snippet: ${pageInfo.bodyTextSnippet}`);
      
      let errorMsg = pageInfo.errorText;
      if (!errorMsg) {
        // Removed '가입' to avoid false positive from '회원가입' (Sign up)
        const keywords = ['아이디/비밀번호를 확인해주세요', '틀렸습니다', '올바르지', '실패', 'Cloudflare', 'security verification', 'bot detection'];
        for (const k of keywords) {
          if (pageInfo.bodyTextSnippet.includes(k)) {
            errorMsg = (k === 'Cloudflare' || k === 'security verification') 
              ? 'Blocked by Cloudflare Bot Protection' 
              : `Detected error: ${k}`;
            break;
          }
        }
      }
      
      if (!errorMsg) errorMsg = 'Unknown error (Form may not have submitted properly or silently failed)';
      console.error(`Site status: ${errorMsg}`);
      throw new Error(`Login failed: ${errorMsg}`);
    }
    console.log('Login successful.');

    // Always run attendance if requested
    if (mode === 'attendance') {
      await handleAttendance(page);
    } else if (mode === 'post') {
      await handlePost(page);
    } else if (mode === 'lottery') {
      await handleLottery(page);
    } else if (mode === 'memory' || mode === 'stopwatch' || mode === 'numbers') {
      await require('./time-room-play').runTimeRoomGame(page, SITE_URL, mode, {
        attempts: process.env.TIME_ROOM_ATTEMPTS,
        targetRank: Number(process.env.TIME_ROOM_TARGET_RANK) || null,
        nickname: process.env.TIME_ROOM_NICKNAME || '칩헤드나',
        // 초침 멈추기: 멈추기 버튼이 나타난 시각 + 10초 + offset. 모의 검증에서 약 +2ms 치우쳐 기본값을 -2ms로 둔다.
        stopwatchOffsetMs: process.env.STOPWATCH_OFFSET_MS ? Number(process.env.STOPWATCH_OFFSET_MS) : -2,
        // 시간의 숫자판: 숫자판이 나타난 뒤 마지막 터치까지 걸릴 목표 시간(초). 기본 12.5초 (13초까지 감점 없음, 이후 0.25초당 -1점)
        numbersSeconds: process.env.NUMBERS_SECONDS ? Number(process.env.NUMBERS_SECONDS) : 12.5,
      });
    } else if (mode === 'info') {
      await require('./time-room').handleTimeRoomInfo(page, SITE_URL);
    }

  } catch (error) {
    console.error('Error during bot execution:', error);
    await page.screenshot({ path: `error-${mode}-${Date.now()}.png` });
    throw error;
  } finally {
    await browser.close();
  }
}

const ATTENDANCE_REJECTION_MESSAGE = '출석 가능 시간은 평일 오전 6시~11시입니다';

// 사이트의 시간대 거부(출석 창 밖)를 감지했을 때의 처리. 어느 경우든 출석이 안 됐으므로 throw → 이슈로 알린다.
// - 지금이 창 밖이면: 출석 도중 11:00을 넘긴 경우 → 오늘 출석 누락(ATTENDANCE_MISSED)
// - 지금이 창 안인데도 거부되면: 사이트의 출석 가능 시간이 바뀐 것일 수 있음(ATTENDANCE_TIME_REJECTED)
function handleAttendanceTimeRejection(context) {
  const kstNow = getKstNow();
  if (!isWithinAttendanceWindow(kstNow)) {
    const missedMsg =
      `ATTENDANCE_MISSED: 오늘(${formatKstDate(kstNow)}) 출석을 놓쳤습니다. 현재 KST ${formatKstHm(kstNow)}에 ` +
      `사이트가 출석 가능 시간이 아니라며 거부했습니다. (${context})`;
    console.error(missedMsg);
    throw new Error(missedMsg);
  }
  const errorMsg =
    `ATTENDANCE_TIME_REJECTED: 창 안(현재 KST ${formatKstHm(kstNow)})인데도 사이트가 거부했습니다. ` +
    `사이트의 출석 가능 시간이 변경됐을 수 있습니다. 메시지: "${ATTENDANCE_REJECTION_MESSAGE}" (${context})`;
  console.error(errorMsg);
  throw new Error(errorMsg);
}

// 오늘 출석이 끝났음을 표시 파일에 기록한다. (ATTENDANCE_MARKER_FILE이 설정된 경우)
// 워크플로우는 이 파일을 'attendance-done-<KST 날짜>' 캐시로 저장해, 같은 날 뒤이어 시작되는
// 예약 실행이 다시 출석하지 않도록 하고, 11:00 이후 '출석 누락' 판단에도 사용한다.
function markAttendanceDone(detail) {
  const markerFile = process.env.ATTENDANCE_MARKER_FILE;
  if (!markerFile) return;
  const fs = require('fs');
  const kstNow = getKstNow();
  fs.writeFileSync(markerFile, `${formatKstDate(kstNow)} ${formatKstHm(kstNow)} KST ${detail}\n`);
  console.log(`출석 완료 기록을 남겼습니다: ${markerFile}`);
}

async function handleAttendance(page) {
  // 공휴일·주말·출석 시간대(평일 06:00~11:00 KST) 판단과 06:00까지의 대기는 runBot 사전 점검에서 끝났다.
  const kstNow = getKstNow();
  console.log(`Navigating to attendance page... (현재 KST ${formatKstHm(kstNow)})`);
  await page.goto(`${SITE_URL}attendance`);
  await page.waitForTimeout(3000);

  // ── Check for time-restriction rejection ──
  // The site rejects attendance outside weekdays 06:00-11:00 KST with this message.
  const bodyText = await page.locator('body').innerText();
  const rejectionMessage = ATTENDANCE_REJECTION_MESSAGE;
  if (bodyText.includes(rejectionMessage)) {
    handleAttendanceTimeRejection('페이지 로드 직후');
  }

  // ── Check if already checked in ──
  const alreadyCheckedPhrases = ['출석 완료', '이미 출석', '오늘 출석을 완료'];
  for (const phrase of alreadyCheckedPhrases) {
    if (bodyText.includes(phrase)) {
      console.log(`Already checked in today (detected: "${phrase}"). Skipping.`);
      markAttendanceDone(`already checked in ("${phrase}")`);
      return;
    }
  }

  console.log('Selecting attendance option: 출근 완료!');
  const optionBtn = page.locator('button:has-text("출근 완료!")');
  if (await optionBtn.isVisible()) {
    await optionBtn.click();
  } else {
    console.log('Option "출근 완료!" not found, searching for alternatives...');
    const altOptions = ["오늘도 화이팅", "좋은 아침입니다", "커피 한 잔 하실래요?", "오늘도 무사히", "직접 입력"];
    let found = false;
    for (const opt of altOptions) {
      const btn = page.locator(`button:has-text("${opt}")`);
      if (await btn.isVisible()) {
        await btn.click();
        found = true;
        console.log(`Selected alternative option: "${opt}"`);
        break;
      }
    }
    if (!found) {
      console.log('Page body text (first 500 chars):', bodyText.substring(0, 500));
      throw new Error('ATTENDANCE_NO_OPTION: 출석 옵션 버튼을 찾을 수 없습니다.');
    }
  }

  console.log('Clicking the final attendance button...');
  const submitBtn = page.locator('button:has-text("출석하기")').first();
  await submitBtn.click();
  
  await page.waitForTimeout(3000);

  // ── Verify after submit — check for late rejection ──
  // 제출 사이에 11:00을 넘겨(경계 레이스) 거부될 수 있다. 이때도 창 밖이면 건너뛰고,
  // 창 안인데 거부되면 사이트 시간 변경 의심으로 알린다.
  const afterText = await page.locator('body').innerText();
  if (afterText.includes(rejectionMessage)) {
    handleAttendanceTimeRejection('출석 제출 후');
  }

  console.log('Attendance completed successfully.');
  markAttendanceDone('checked in');
}

async function handlePost(page) {
  console.log('Navigating to posting page...');
  await page.goto(`${SITE_URL}posts/new`, { waitUntil: 'networkidle', timeout: 30000 });

  // This is a Next.js CSR page — wait for React to mount the category selection screen.
  console.log('Waiting for Next.js CSR hydration...');
  await page.waitForTimeout(5000);

  const kstDate = new Date(new Date().toLocaleString("en-US", { timeZone: "Asia/Seoul" }));
  const day = kstDate.getDay(); // 0: Sun, 1: Mon, 2: Tue, 3: Wed, 4: Thu, 5: Fri, 6: Sat

  let categoryName = "긍정 문구";
  let title = "💡 [오늘의 명언] 긍정적인 하루를 시작하세요";
  let content = "오늘 하루도 작은 목표를 세우고 하나씩 달성해보는 건 어떨까요?\n\n여러분의 오늘 하루도 의미 있는 작은 성취들로 가득하길 응원합니다! 🙌";
  // "동료 칭찬" 카테고리에서만 사용: 태그할 동료 이름 (긍정 문구일 땐 null 유지)
  let taggedCoworker = null;

  if (day === 5) {
    categoryName = "동료 칭찬";

    let selectedName = null;
    try {
      const fs = require('fs');
      const path = require('path');
      const coworkersFile = path.join(__dirname, 'data', 'coworkers.txt');
      
      if (fs.existsSync(coworkersFile)) {
        const fileContent = fs.readFileSync(coworkersFile, 'utf8');
        const names = fileContent
          .split(/\r?\n/)
          .map(name => name.trim())
          .filter(name => name.length > 0);
          
        if (names.length > 0) {
          // 기준일(data/coworker-rotation.json)부터 '공휴일이 아닌 금요일'만 세어 순서대로 선택한다.
          // 공휴일 금요일은 순번을 소모하지 않으므로 그 주 차례인 동료는 다음 금요일로 넘어가고,
          // 연도가 바뀌어도 순번이 처음으로 되돌아가지 않는다. (목록 한 바퀴 동안 중복·누락 없음)
          const rotation = loadCoworkerRotation();
          if (!names.includes(rotation.anchorName)) {
            console.warn(
              `⚠️ coworker-rotation.json의 기준 동료 "${rotation.anchorName}"이(가) coworkers.txt에 없습니다. ` +
              `목록 첫 사람(${names[0]})을 기준으로 순번을 계산합니다.`
            );
          }
          const pick = pickCoworkerForDate(kstDate, names, loadHolidays(), rotation);
          selectedName = pick.name;
          console.log(
            `Selected co-worker for praise: ${selectedName} ` +
            `(기준 ${rotation.anchorDate} ${rotation.anchorName} → 포스팅 금요일 ${pick.steps}회 경과, ${pick.index + 1}/${names.length}번)`
          );
        } else {
          throw new Error('coworkers.txt is empty.');
        }
      } else {
        throw new Error(`coworkers.txt not found at ${coworkersFile}`);
      }
    } catch (fsError) {
      console.error('Error reading coworkers.txt:', fsError);
      throw new Error(`Cannot prepare co-worker praise post: ${fsError.message}`);
    }

    taggedCoworker = selectedName;
    title = `${selectedName}님을 칭찬합니다.`;
    content = `${selectedName}님과 함께 근무할 수 있어 무척 든든하고 행복합니다.\n` +
              `언제나 따뜻한 미소와 적극적인 배려로 동료들에게 큰 힘이 되어 주셔서 깊이 감사드립니다.\n\n` +
              `우리 모두 서로 격려하고 고마움을 나누는 밝은 직장 분위기가 이어지길 바라며, ${selectedName}님의 행복한 하루를 응원합니다! 👍`;
  } else if (day === 3) {
    // 수요일: "긍정 문구" 카테고리로 "오늘의 행복 한마디" 포스팅.
    // 1순위) 외부 API(행복 명언)로 매주 새로운 글을 자동 수집 — 월요일(일반 명언)과 "행복" 테마로 차별화.
    // 2순위) API 실패 시 data/life-tips.json을 주차 순환 선택하여 폴백.
    categoryName = "긍정 문구";
    let happinessFetched = false;
    try {
      console.log('Fetching happiness quote from API...');
      const response = await fetch('https://api.sobabear.com/happiness/random-quote');
      if (response.ok) {
        const json = await response.json();
        const data = json && json.data;
        if (data && data.content) {
          title = `🍀 [오늘의 행복 한마디] ${data.author || ''}의 한마디`.replace(/\s+의 한마디$/, '의 한마디');
          content = `"${data.content}"\n\n- ${data.author || '행복 명언'} -`;
          happinessFetched = true;
          console.log(`Successfully fetched happiness quote: ${title}`);
        } else {
          console.log('Happiness API response missing content, will fall back.');
        }
      } else {
        console.log(`Failed to fetch happiness quote, status: ${response.status}, will fall back.`);
      }
    } catch (apiError) {
      console.log('Error fetching happiness API, will fall back to life-tips.json:', apiError.message);
    }

    // 폴백: 외부 API 실패 시 로컬 생활정보 목록을 주차 순환으로 사용
    if (!happinessFetched) {
      try {
        const fs = require('fs');
        const path = require('path');
        const tipsFile = path.join(__dirname, 'data', 'life-tips.json');

        if (fs.existsSync(tipsFile)) {
          const tips = JSON.parse(fs.readFileSync(tipsFile, 'utf8'));
          if (Array.isArray(tips) && tips.length > 0) {
            // 연중 주차(week-of-year)로 인덱스를 정해 매주 다음 글이 순서대로 등록되도록 함
            const weekOfYear = getWeekOfYear(kstDate);
            const tip = tips[weekOfYear % tips.length];
            title = `💡 [알면 도움이 되는 생활 정보] ${tip.title}`;
            content = tip.content;
            console.log(`Fallback: selected life tip (week ${weekOfYear}): ${tip.title}`);
          } else {
            console.log('life-tips.json is empty, using default content.');
          }
        } else {
          console.log(`life-tips.json not found at ${tipsFile}, using default content.`);
        }
      } catch (tipError) {
        console.error('Error reading life-tips.json, using default content:', tipError);
      }
    }
  } else {
    // 월요일(및 그 외 수동 실행일): "긍정 문구" 카테고리로 "오늘의 명언 + 의미 해설" 포스팅.
    // data/quotes.json(명언+저자+해설)을 주차 순환 선택 → 매주 다른 명언과 함께 정확한 의미 해설이 등록됨.
    categoryName = "긍정 문구";
    try {
      const fs = require('fs');
      const path = require('path');
      const quotesFile = path.join(__dirname, 'data', 'quotes.json');

      if (fs.existsSync(quotesFile)) {
        const quotes = JSON.parse(fs.readFileSync(quotesFile, 'utf8'));
        if (Array.isArray(quotes) && quotes.length > 0) {
          // 연중 주차(week-of-year)로 인덱스를 정해 매주 다음 명언이 순서대로 등록되도록 함
          const weekOfYear = getWeekOfYear(kstDate);
          const q = quotes[weekOfYear % quotes.length];
          const author = q.profile ? `${q.author} (${q.profile})` : q.author;
          // 저자가 사람이면 "○○의 한마디", 속담/격언 등이면 라벨만 표기
          title = q.profile ? `💡 [오늘의 명언] ${q.author}의 한마디` : `💡 [오늘의 명언] ${q.author}`;
          content = `"${q.quote}"\n\n- ${author} -\n\n💬 의미: ${q.meaning}`;
          console.log(`Selected quote (week ${weekOfYear}): ${q.author}`);
        } else {
          console.log('quotes.json is empty, using default content.');
        }
      } else {
        console.log(`quotes.json not found at ${quotesFile}, using default content.`);
      }
    } catch (quoteError) {
      console.error('Error reading quotes.json, using default content:', quoteError);
    }
  }

  try {
    // ── Step 1: Select the post category ──
    // The page first shows a category picker: "어떤 글을 작성하시겠어요?"
    //   - 긍정 문구 (+10 물방울)
    //   - 동료 칭찬 (+30 물방울)
    //   - 퀘스트 (준비중)
    // We need to click categoryName before the title/content form appears.
    console.log(`Selecting post category: ${categoryName}...`);

    const categorySelectors = [
      `text=${categoryName}`,
      `:text("${categoryName}")`,
      `div:has-text("${categoryName}")`,
      `button:has-text("${categoryName}")`,
      `a:has-text("${categoryName}")`,
    ];

    let categoryClicked = false;
    for (const sel of categorySelectors) {
      console.log(`Trying category selector: ${sel}`);
      try {
        const loc = page.locator(sel).first();
        await loc.waitFor({ state: 'visible', timeout: 10000 });
        await loc.click();
        categoryClicked = true;
        console.log(`Clicked category with selector: ${sel}`);
        break;
      } catch {
        console.log(`Category selector ${sel} not found, trying next...`);
      }
    }

    if (!categoryClicked) {
      // Maybe the category was already selected (page remembered last choice)
      console.log('Could not find category buttons. Checking if form is already visible...');
    }

    // Wait for the form to render after category selection
    console.log('Waiting for post form to appear...');
    await page.waitForTimeout(3000);

    // Log the page state after category selection
    const bodyText = await page.locator('body').innerText();
    console.log('Page body text after category (first 500 chars):', bodyText.substring(0, 500));

    // ── Step 2: Fill the title ──
    console.log('Filling post title...');
    const titleSelectors = [
      'input[placeholder*="제목"]',
      'input[name="title"]',
      'input[type="text"]',
    ];

    let titleInput = null;
    for (const sel of titleSelectors) {
      console.log(`Trying title selector: ${sel}`);
      const loc = page.locator(sel).first();
      try {
        await loc.waitFor({ state: 'visible', timeout: 10000 });
        titleInput = loc;
        console.log(`Found title input with selector: ${sel}`);
        break;
      } catch {
        console.log(`Selector ${sel} not found, trying next...`);
      }
    }

    if (!titleInput) {
      const html = await page.content();
      console.log('Full page HTML (first 3000 chars):', html.substring(0, 3000));
      throw new Error('Could not find any title input element on the posting page.');
    }

    await titleInput.fill(title);
    console.log('Title filled successfully.');

    // ── Step 2.5: Tag the co-worker (동료 칭찬 카테고리 전용, 필수 항목) ──
    // "태그할 동료" 필드는 자동완성 방식이라 이름을 입력한 뒤 드롭다운 항목을 클릭해야 실제 태그가 됩니다.
    // 이 필드를 채우지 않으면 등록이 유효성 검증에서 막힙니다.
    if (taggedCoworker) {
      console.log(`Tagging co-worker: ${taggedCoworker}...`);
      const tagSelectors = [
        'input[placeholder*="동료"]',
        'input[placeholder*="태그"]',
        'input[placeholder*="이름"]',
        'input[placeholder*="검색"]',
      ];

      let tagInput = null;
      for (const sel of tagSelectors) {
        console.log(`Trying tag-coworker selector: ${sel}`);
        const loc = page.locator(sel).first();
        try {
          await loc.waitFor({ state: 'visible', timeout: 5000 });
          tagInput = loc;
          console.log(`Found tag-coworker input with selector: ${sel}`);
          break;
        } catch {
          console.log(`Tag selector ${sel} not found, trying next...`);
        }
      }

      if (!tagInput) {
        // 어떤 input들이 있는지 진단용으로 남김 — 태그 없이는 등록이 막히므로 명시적으로 실패 처리.
        const inputsInfo = await page.locator('input').evaluateAll(
          els => els.map(e => ({ placeholder: e.placeholder, name: e.name, type: e.type }))
        ).catch(() => []);
        console.log('Available inputs on page:', JSON.stringify(inputsInfo));
        throw new Error('Could not find the "태그할 동료" input. 동료 칭찬 requires tagging a co-worker.');
      }

      // 이름을 입력하고 자동완성 드롭다운에서 정확히 일치하는 항목을 선택
      await tagInput.click();
      await tagInput.fill('');
      await tagInput.type(taggedCoworker, { delay: 120 });
      await page.waitForTimeout(1500);

      const optionSelectors = [
        `li:has-text("${taggedCoworker}")`,
        `[role="option"]:has-text("${taggedCoworker}")`,
        `div[class*="option"]:has-text("${taggedCoworker}")`,
        `div[class*="item"]:has-text("${taggedCoworker}")`,
        `ul li:has-text("${taggedCoworker}")`,
      ];

      let tagged = false;
      for (const sel of optionSelectors) {
        const opt = page.locator(sel).first();
        try {
          await opt.waitFor({ state: 'visible', timeout: 3000 });
          await opt.click();
          tagged = true;
          console.log(`Selected co-worker from dropdown with selector: ${sel}`);
          break;
        } catch {
          console.log(`Dropdown option selector ${sel} not found, trying next...`);
        }
      }

      if (!tagged) {
        throw new Error(`Could not select co-worker "${taggedCoworker}" from the autocomplete results.`);
      }

      // 자동완성 항목을 클릭해도 실제 React 상태에 반영되지 않는 경우가 있으므로,
      // 선택된 동료 칩이 생겼는지 제출 전에 확인한다.
      await page.waitForTimeout(500);
      const selectedTag = page.getByText(
        new RegExp(`^@${escapeRegExp(taggedCoworker)}(?:$|\\()`)
      ).first();
      const selectedTagText = await selectedTag.innerText().catch(() => '');
      const tagInputVisible = await tagInput.isVisible().catch(() => false);
      const tagInputValue = tagInputVisible ? await tagInput.inputValue().catch(() => '') : '';
      const tagConfirmed = await selectedTag.isVisible().catch(() => false);

      console.log(
        `Co-worker tag confirmation: confirmed=${tagConfirmed}, ` +
        `inputVisible=${tagInputVisible}, inputValue="${tagInputValue}", ` +
        `section="${selectedTagText.replace(/\s+/g, ' ').trim().slice(0, 200)}"`
      );
      if (!tagConfirmed) {
        throw new Error(
          `Co-worker "${taggedCoworker}" was clicked, but the selected tag chip was not confirmed.`
        );
      }
    }

    // ── Step 3: Fill the content ──
    console.log('Filling post content...');
    const contentSelectors = [
      'textarea[placeholder*="내용"]',
      'textarea[name="content"]',
      'textarea',
      'div[contenteditable="true"]',
      '.toastui-editor-contents',
    ];

    let contentArea = null;
    for (const sel of contentSelectors) {
      console.log(`Trying content selector: ${sel}`);
      const loc = page.locator(sel).first();
      try {
        await loc.waitFor({ state: 'visible', timeout: 10000 });
        contentArea = loc;
        console.log(`Found content area with selector: ${sel}`);
        break;
      } catch {
        console.log(`Selector ${sel} not found, trying next...`);
      }
    }

    if (!contentArea) {
      throw new Error('Could not find any content textarea on the posting page.');
    }

    await contentArea.fill(content);
    console.log('Content filled successfully.');

    // ── Step 4: Submit ──
    console.log('Clicking the post submit button...');
    const submitSelectors = [
      'button:has-text("등록하기")',
      'button:has-text("등록")',
      'button:has-text("작성")',
      'button[type="submit"]',
    ];

    let submitBtn = null;
    for (const sel of submitSelectors) {
      const loc = page.locator(sel).last();
      try {
        await loc.waitFor({ state: 'visible', timeout: 5000 });
        submitBtn = loc;
        console.log(`Found submit button with selector: ${sel}`);
        break;
      } catch {
        continue;
      }
    }

    if (!submitBtn) {
      throw new Error('Could not find any submit button on the posting page.');
    }

    if (await submitBtn.isDisabled()) {
      const formError = await getVisibleFormError(page);
      throw new Error(
        `Post submit button is disabled.${formError ? ` Form error: ${formError}` : ''}`
      );
    }

    const urlBeforeSubmit = page.url();
    const postResponses = [];
    const dialogMessages = [];
    const responseListener = response => {
      if (response.request().method() === 'POST') postResponses.push(response);
    };
    // 등록 시 사이트가 확인 대화상자(예: "등록하시겠습니까?")를 띄우는 경우가 있다.
    // 이때 dismiss()로 닫으면 등록이 '취소'되어 작성 폼에 그대로 머무른다 —
    // 이것이 이슈 #2(태그·내용이 모두 채워졌는데도 폼이 사라지지 않던 현상)의 실제 원인이다.
    // (Playwright는 핸들러가 없으면 대화상자를 자동 dismiss 하므로 과거 실행도 동일하게 취소됨.)
    // 따라서 accept()로 등록을 진행시킨다. alert 성격의 대화상자는 accept/dismiss 동작이 동일하다.
    const dialogListener = async dialog => {
      const message = dialog.message();
      dialogMessages.push(message);
      console.log(`Browser dialog after submit: type=${dialog.type()}, message="${message}"`);
      await dialog.accept().catch(() => {});
    };
    page.on('response', responseListener);
    page.on('dialog', dialogListener);

    // ── Step 5: 등록 성공 신호(주소 변경 또는 작성 폼 사라짐)를 최대 15초간 폴링 ──
    // 확인 대화상자를 accept한 뒤 실제 네비게이션이 일어나는 시간까지 함께 기다린다.
    // 등록 버튼 클릭만으로는 성공을 알 수 없으므로(필수 필드 누락·확인창 취소 시 폼에 그대로 남음)
    // 이 신호를 확인해 조용한 실패를 잡아낸다.
    let submitVerified = false;
    try {
      await submitBtn.click();

      const deadline = Date.now() + 15000;
      while (Date.now() < deadline) {
        if (page.url() !== urlBeforeSubmit) {
          submitVerified = true;
          break;
        }
        const formGone = !(await page
          .locator('button:has-text("등록하기")')
          .first()
          .isVisible()
          .catch(() => false));
        if (formGone) {
          submitVerified = true;
          break;
        }
        // 주 1회/일 1회 제한 안내가 뜬 경우, 이미 등록된 것으로 보고 성공 처리
        if (dialogMessages.some(isAlreadyCompletedMessage)) {
          submitVerified = true;
          break;
        }
        await page.waitForTimeout(500);
      }
    } finally {
      page.off('response', responseListener);
      page.off('dialog', dialogListener);
    }

    if (!submitVerified) {
      const dialogError = dialogMessages.join(' | ');
      // 제한 안내(주 1회 등)를 뒤늦게 확인한 경우에도 성공으로 간주
      if (dialogError && isAlreadyCompletedMessage(dialogError)) {
        console.log(
          `Post was already completed for the allowed period; treating this rerun as successful: ${dialogError}`
        );
        return;
      }

      const bodyAfter = await page.locator('body').innerText().catch(() => '');
      const formError = await getVisibleFormError(page);
      const responseDetails = [];
      for (const response of postResponses) {
        const body = await readResponseBody(response);
        responseDetails.push(
          `${response.status()} ${response.url()}${body ? ` — ${body}` : ''}`
        );
      }
      console.log('Page body text after submit (first 500 chars):', bodyAfter.substring(0, 500));
      console.log(
        'POST responses after submit:',
        responseDetails.length > 0 ? responseDetails.join(' | ') : '(none captured)'
      );
      if (formError) console.log('Visible form error after submit:', formError);

      const diagnostic = [
        dialogError ? `browser dialog: ${dialogError}` : '',
        formError ? `form error: ${formError}` : '',
        responseDetails.length > 0 ? `POST responses: ${responseDetails.join(' | ')}` : 'no POST response captured',
      ].filter(Boolean).join('; ');
      throw new Error(
        `Post submission failed: still on the write form after clicking 등록하기; ${diagnostic}`
      );
    }

    console.log('Post completed successfully!');
  } catch (err) {
    console.log('Error during post submission:', err);
    throw err;
  }
}

// data/lottery.json에서 응모 대상 물품 목록을 읽어 정규화한다.
function loadLotteryTargets() {
  const fs = require('fs');
  const path = require('path');
  const lotteryFile = path.join(__dirname, 'data', 'lottery.json');

  if (!fs.existsSync(lotteryFile)) {
    console.log(`lottery.json not found at ${lotteryFile}. No lottery targets configured.`);
    return [];
  }

  try {
    const parsed = JSON.parse(fs.readFileSync(lotteryFile, 'utf8'));
    const targets = normalizeLotteryTargets(parsed);
    if (targets.length === 0) {
      console.log('lottery.json is empty or has no valid entries.');
    }
    return targets;
  } catch (err) {
    console.error('Error reading lottery.json:', err);
    throw new Error(`Cannot read lottery targets: ${err.message}`);
  }
}

// 뽑기 페이지의 각 카드 정보를 수집하고, 카드별 "뽑기" 버튼에 data-lottery-index 속성을 부여한다.
// (버튼에 인덱스를 심어두면, 순수 계산으로 고른 대상을 Playwright로 정확히 클릭할 수 있다.)
async function collectLotteryCards(page) {
  return page.evaluate(() => {
    const buttons = Array.from(document.querySelectorAll('button'))
      .filter(btn => /뽑기/.test(btn.textContent || ''));

    const cards = [];
    buttons.forEach((btn, i) => {
      // 버튼에서 위로 올라가며 "당첨확률"을 포함하는 가장 가까운 조상(=카드)을 찾는다.
      let el = btn;
      let card = null;
      for (let depth = 0; depth < 10 && el; depth++) {
        if ((el.textContent || '').includes('당첨확률')) { card = el; break; }
        el = el.parentElement;
      }
      const source = card || btn;
      btn.setAttribute('data-lottery-index', String(i));
      cards.push({
        index: i,
        text: (source.textContent || '').replace(/\s+/g, ' ').trim(),
      });
    });
    return cards;
  });
}

// 특정 카드의 "뽑기" 버튼을 클릭해 1회 응모한다. 응모 성공 여부와 사이트 메시지를 반환한다.
async function drawLotteryCard(page, index) {
  const btn = page.locator(`button[data-lottery-index="${index}"]`).first();

  try {
    await btn.waitFor({ state: 'visible', timeout: 5000 });
  } catch {
    return { success: false, message: 'draw button not found' };
  }

  if (await btn.isDisabled().catch(() => false)) {
    return { success: false, message: 'draw button is disabled' };
  }

  // 응모 시 확인 대화상자가 뜨면 accept 하여 진행한다. (handlePost와 동일한 처리)
  const dialogMessages = [];
  const dialogListener = async dialog => {
    dialogMessages.push(dialog.message());
    console.log(`Browser dialog during draw: type=${dialog.type()}, message="${dialog.message()}"`);
    await dialog.accept().catch(() => {});
  };
  page.on('dialog', dialogListener);

  try {
    await btn.click({ force: true });
    await page.waitForTimeout(3000);
  } finally {
    page.off('dialog', dialogListener);
  }

  // 화면 토스트/알림과 대화상자 메시지를 모아 부족·실패 여부를 판단한다.
  const toast = await getVisibleFormError(page).catch(() => '');
  const combined = [dialogMessages.join(' | '), toast].filter(Boolean).join(' | ');

  if (isInsufficientDropletMessage(combined)) {
    return { success: false, insufficient: true, message: combined };
  }
  if (/실패|오류|에러/.test(combined)) {
    return { success: false, message: combined };
  }

  return { success: true, message: combined };
}

async function handleLottery(page) {
  console.log('Navigating to lottery (물방울 뽑기) page...');
  // NOTE: '/gacha'는 사이트(green-office.uk)의 실제 페이지 경로라 그대로 유지한다.
  await page.goto(`${SITE_URL}gacha`, { waitUntil: 'networkidle', timeout: 30000 });

  // Next.js CSR 페이지 — React 마운트를 기다린다.
  console.log('Waiting for Next.js CSR hydration...');
  await page.waitForTimeout(5000);

  const targets = loadLotteryTargets();
  if (targets.length === 0) {
    console.log('No lottery targets configured in data/lottery.json. Nothing to do.');
    return;
  }
  console.log(
    `Lottery targets: ${targets.map(t => `${t.name}(>=${t.minProbability}%)`).join(', ')}`
  );

  const pageText = await page.locator('body').innerText();
  const draws = parseRemainingDraws(pageText);
  let remaining = draws ? draws.remaining : null;
  console.log(`Remaining draws today: ${draws ? `${draws.remaining}/${draws.total}` : 'unknown'}`);
  if (remaining === 0) {
    console.log('No draws remaining today. Skipping.');
    return;
  }

  // 카드가 늦게 뜨는 경우를 위해 최대 15초까지 기다린다.
  let cards = await collectLotteryCards(page);
  for (let i = 0; i < 15 && cards.length === 0; i++) {
    await page.waitForTimeout(1000);
    cards = await collectLotteryCards(page);
  }
  console.log(`Found ${cards.length} lottery card(s).`);
  if (cards.length === 0) {
    const latestText = await page.locator('body').innerText();
    const pageState = classifyLotteryPage(latestText, 0);
    if (pageState === 'empty') {
      // 뽑기 페이지는 정상인데 상품이 모두 소진된 상태 → 실패가 아니라 정상 종료
      console.log('현재 뽑기 상품이 없습니다(모두 소진). 응모할 것이 없어 정상 종료합니다.');
      return;
    }
    console.log('Page body text (first 500 chars):', latestText.substring(0, 500));
    throw new Error('LOTTERY_NO_CARDS: 뽑기 페이지가 정상적으로 표시되지 않아 카드를 찾을 수 없습니다.');
  }

  const plan = planLotteryDraws(cards, targets);
  for (const entry of plan) {
    const prob = entry.probability != null ? `${entry.probability}%` : 'N/A';
    console.log(`Plan — ${entry.name}: status=${entry.status}, probability=${prob}, minProbability=${entry.minProbability}%`);
  }

  let drawn = 0;
  for (const entry of plan) {
    if (entry.status !== 'eligible') {
      console.log(`- ${entry.name}: skip (${entry.status})`);
      continue;
    }
    if (remaining != null && remaining <= 0) {
      console.log(`- ${entry.name}: skip (no draws remaining today)`);
      continue;
    }

    console.log(
      `- ${entry.name}: entering lottery ` +
      `(당첨확률 ${entry.probability}% >= 기준 ${entry.minProbability}%), 물방울 -${LOTTERY_DRAW_COST} 예상`
    );
    const result = await drawLotteryCard(page, entry.index);
    if (result.success) {
      drawn++;
      if (remaining != null) remaining -= 1;
      console.log(`  ✅ ${entry.name} 응모 완료.${result.message ? ` (${result.message})` : ''}`);
    } else if (result.insufficient) {
      console.log(`  ⛔ 물방울이 부족하여 응모를 중단합니다. (${result.message})`);
      break;
    } else {
      console.log(`  ⚠️ ${entry.name} 응모 실패: ${result.message || 'unknown reason'}`);
    }

    // 연속 클릭으로 인한 UI 처리 지연을 피하기 위해 잠시 대기
    await page.waitForTimeout(1500);
  }

  console.log(`Lottery finished. Draws performed: ${drawn} (물방울 약 ${drawn * LOTTERY_DRAW_COST} 차감).`);
}

// 시간의 방(/time-room/3) "기억의 조각": 재도전(물방울 10개 소모)을 눌러 4x4 카드 짝 맞추기를 한 판 플레이한다.
async function handleMemoryGame(page) {
  const { playMemoryGame } = require('./memory-game');
  console.log('Navigating to time-room/3 (기억의 조각)...');
  await page.goto(`${SITE_URL}time-room/3`, { waitUntil: 'networkidle', timeout: 45000 });
  await page.waitForTimeout(5000); // Next.js CSR 하이드레이션 대기
  const readDroplets = async () => {
    const text = (await page.locator('body').innerText().catch(() => '')).replace(/\s+/g, ' ');
    const m = text.match(/내 물방울\s*([0-9,]+)/);
    return m ? Number(m[1].replace(/,/g, '')) : null;
  };
  const before = (await page.locator('body').innerText()).replace(/\s+/g, ' ');
  console.log('도전 전 화면:', (before.match(/기억의 조각.*?재도전[^ ]* ?[^ ]*/) || [before.slice(0, 200)])[0]);
  const dropletsBefore = await readDroplets();
  console.log(`도전 전 물방울: ${dropletsBefore}`);
  try {
    await playMemoryGame(page, { log: console.log });
  } finally {
    // 결과 반영 후 최종 점수·물방울을 다시 읽는다.
    await page.goto(`${SITE_URL}time-room/3`, { waitUntil: 'networkidle', timeout: 45000 }).catch(() => {});
    await page.waitForTimeout(4000);
    const after = (await page.locator('body').innerText().catch(() => '')).replace(/\s+/g, ' ');
    const dropletsAfter = await readDroplets();
    console.log(`도전 후 물방울: ${dropletsAfter}${dropletsBefore != null && dropletsAfter != null ? ` (변화 ${dropletsAfter - dropletsBefore})` : ''}`);
    console.log('도전 후 화면:', (after.match(/종합 점수.*?랭킹 보기/) || [after.slice(0, 300)])[0].slice(0, 400));
  }
}

module.exports = {
  runBot,
  // Exported for focused unit tests; browser workflow remains behind runBot.
  isAlreadyCompletedMessage,
  summarizeResponseBody,
  getWeekOfYear,
  // 출석 시간창 판별 순수 유틸 — 브라우저 없이 단위 테스트 가능.
  isWithinAttendanceWindow,
  ATTENDANCE_REJECTION_MESSAGE,
  // 공휴일 건너뛰기 순수 유틸
  formatKstDate,
  getHolidayName,
  hasHolidayDataForYear,
  planAttendance,
  getHolidaySkipReason,
  HOLIDAY_SKIP_ACTIVITIES,
  // 동료 칭찬 순번 순수 유틸
  countPostingFridays,
  pickCoworkerForDate,
  // 물방울 뽑기(lottery) 순수 유틸 — 브라우저 없이 단위 테스트 가능.
  parseLotteryProbability,
  parseLotteryStock,
  parseRemainingDraws,
  isInsufficientDropletMessage,
  normalizeLotteryTargets,
  planLotteryDraws,
  classifyLotteryPage,
  DEFAULT_LOTTERY_THRESHOLD,
  LOTTERY_DRAW_COST,
};
