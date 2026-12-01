import { chromium } from 'playwright';

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1100, height: 950 } });
await page.goto('http://localhost:5200');
await page.waitForSelector('.azimuth-ring');
await page.screenshot({ path: '/tmp/azimuth-shots/8-default-polished.png' });

await page.getByRole('button', { name: '全部遮住' }).click();
await page.waitForTimeout(150);
const spanValue = await page.locator('.plan-card').first().locator('.num-input').nth(1).inputValue();
console.log('整圈跨度输入框显示:', spanValue);
await page.screenshot({ path: '/tmp/azimuth-shots/9-full-cover-polished.png' });

// 极小跨度视觉
await page.getByRole('button', { name: '刚好碰边' }).click();
await page.locator('.plan-card').first().locator('.num-input').nth(1).fill('2');
await page.locator('.plan-card').first().locator('.num-input').nth(1).blur();
await page.waitForTimeout(150);
const tinySpan = await page.locator('.plan-card').first().locator('.num-input').nth(1).inputValue();
console.log('最小跨度被夹住为:', tinySpan);
await page.screenshot({ path: '/tmp/azimuth-shots/10-tiny-span.png' });

await browser.close();
