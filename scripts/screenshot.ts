import puppeteer from 'puppeteer-core';

const browser = await puppeteer.launch({
  executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  headless: true,
  args: ['--no-sandbox', '--disable-dev-shm-usage'],
});
const page = await browser.newPage();
await page.setViewport({ width: 1280, height: 1000, deviceScaleFactor: 2 });
await page.goto('http://localhost:4173', { waitUntil: 'networkidle0' });

// 场景 1：默认态（A 选中 api，B 选中 upload）
await page.screenshot({ path: 'scripts/shots/01-default.png', fullPage: true });

// 场景 2：禁用 api 段 → 失效态 + 校验提示
await page.click('#form-a .toggles label:nth-of-type(1) input[type=checkbox]');
await new Promise((r) => setTimeout(r, 100));
await page.screenshot({ path: 'scripts/shots/02-stale-disabled.png', fullPage: true });

// 场景 3：触发原生必填校验
await page.click('#form-a button[type=submit]');
await new Promise((r) => setTimeout(r, 200));
await page.screenshot({ path: 'scripts/shots/03-required-bubble.png', fullPage: true });

// 场景 4：键盘焦点环（重载回到干净默认态，聚焦 manual 段，不点击）
await page.reload({ waitUntil: 'networkidle0' });
await page.focus('#form-a input[value=manual]');
await new Promise((r) => setTimeout(r, 150));
// 裁到表单 A 上半部分，聚焦焦点环
const aCard = await page.$('#form-a');
await aCard!.screenshot({ path: 'scripts/shots/04-focus-ring.png' });

// 场景 5：fieldset 整区禁用
await page.click('#form-b .toggles input[type=checkbox]');
await new Promise((r) => setTimeout(r, 100));
await page.screenshot({ path: 'scripts/shots/05-fieldset-disabled.png', fullPage: true });

await browser.close();
console.log('screenshots done');
