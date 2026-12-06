import { chromium } from 'playwright-core';

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1280, height: 1000 } });
await page.addInitScript(() => {
  window.print = () => {};
});
await page.goto('http://localhost:5199');
await page.waitForSelector('.bitcell');

for (const [btn, name, shot] of [
  ['打印练习单', 'practice', '/tmp/e2e-print-practice.pdf'],
  ['打印参考页', 'reference', '/tmp/e2e-print-reference.pdf'],
]) {
  await page.getByRole('button', { name: btn }).click();
  await page.waitForSelector('.print-page');
  await page.emulateMedia({ media: 'print' });
  await page.pdf({ path: shot, format: 'A4', printBackground: true });
  await page.emulateMedia({ media: 'screen' });
  await page.getByRole('button', { name: '关闭打印视图' }).click();
  console.log('pdf written:', shot);
}

await browser.close();
