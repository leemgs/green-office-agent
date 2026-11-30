// 임시 조사용 스크립트: /time-room/3 화면 구조를 읽기만 한다. 어떤 버튼도 클릭하지 않는다.
const { chromium } = require('playwright-extra');
const stealth = require('puppeteer-extra-plugin-stealth')();
chromium.use(stealth);
require('dotenv').config();

const SITE_URL = process.env.SITE_URL || 'https://green-office.uk/';
const { USER_ID, USER_PASSWORD } = process.env;

(async () => {
  if (!USER_ID || !USER_PASSWORD) throw new Error('USER_ID/USER_PASSWORD not set');
  const browser = await chromium.launch({
    headless: true,
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-blink-features=AutomationControlled'],
  });
  const context = await browser.newContext({
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Safari/537.36',
    viewport: { width: 1280, height: 900 },
  });
  const page = await context.newPage();
  try {
    await page.goto(`${SITE_URL}login`);
    await page.waitForTimeout(5000);
    await page.fill('input[placeholder*="아이디"]', USER_ID.trim());
    await page.fill('input[placeholder*="비밀번호"]', USER_PASSWORD.trim());
    await page.locator('button[type="submit"], button:has-text("로그인")').last().click({ force: true });
    await page.waitForTimeout(15000);
    console.log('after login url:', page.url());

    await page.goto(`${SITE_URL}time-room/3`, { waitUntil: 'networkidle', timeout: 45000 });
    await page.waitForTimeout(8000);
    console.log('url:', page.url());

    const info = await page.evaluate(() => {
      const clip = (s, n) => (s || '').replace(/\s+/g, ' ').trim().slice(0, n);
      const buttons = [...document.querySelectorAll('button, [role="button"], a')].map(el => ({
        tag: el.tagName, text: clip(el.innerText, 40), disabled: el.disabled === true,
      })).filter(b => b.text);
      const main = document.querySelector('main') || document.body;
      // 같은 부모 아래에 같은 모양의 자식이 16개 이상 모인 곳을 카드판 후보로 본다.
      const grids = [...document.querySelectorAll('*')].filter(el => el.children.length >= 16 && el.children.length <= 40)
        .map(el => ({
          tag: el.tagName, cls: clip(el.className && el.className.toString(), 160), children: el.children.length,
          firstChildHtml: clip(el.children[0].outerHTML, 500),
          firstChildText: clip(el.children[0].innerText, 40),
        }));
      return {
        text: clip(document.body.innerText, 1500),
        buttons: buttons.slice(0, 40),
        grids: grids.slice(0, 5),
        mainHtmlStart: clip(main.innerHTML, 3000),
        canvases: document.querySelectorAll('canvas').length,
        iframes: document.querySelectorAll('iframe').length,
      };
    });
    console.log(JSON.stringify(info, null, 2));
  } finally {
    await browser.close();
  }
})().catch(err => { console.error('recon failed:', err); process.exit(1); });
