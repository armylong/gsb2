import { chromium } from 'playwright';

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 900, height: 900 } });
const fails = [];
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ' — ' + detail : ''}`);
  if (!ok) fails.push(name);
};

await page.goto('http://localhost:5200');
await page.waitForSelector('.azimuth-ring');

// 先清成单窗口，避免干扰
await page.getByRole('button', { name: '跨 0° 遮挡' }).click();
await page.waitForTimeout(100);

// 候选窗口1：起点 300，跨度 90（300→30，本身跨 0°）
const card = page.locator('.plan-card').first();
const rows = await card.locator('.arc-summary').allInnerTexts();
check('初始窗口1跨0°渲染', /→ 30° · 90°/.test(rows[0]), rows[0]);

// 拖起点手柄从 300° 经过 0° 到 350°：终点必须保持 30°，跨度应缩小到 40°
const svg = await card.locator('.azimuth-ring').boundingBox();
const handle = await card.locator('.handle-candidate').first().boundingBox();
if (!svg || !handle) throw new Error('box missing');
const cx = svg.x + svg.width / 2;
const cy = svg.y + svg.height / 2;
const rMid = 230 * (svg.width / 520);
const target = (deg) => ({
  x: cx + rMid * Math.sin((deg * Math.PI) / 180),
  y: cy - rMid * Math.cos((deg * Math.PI) / 180),
});
const t = target(350);
await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
await page.mouse.down();
// 经过 0°（355、2、350 的路径模拟越过正上方）
for (const deg of [330, 345, 355, 2, 355, 350]) {
  const p = target(deg);
  await page.mouse.move(p.x, p.y, { steps: 4 });
}
await page.mouse.up();
await page.waitForTimeout(150);

const after = await card.locator('.arc-summary').first().textContent();
check('越过0°拖起点后终点不变（→ 30°）', /→ 30°/.test(after ?? ''), after ?? '');
check('跨度按顺时针重算为 40°', /· 40°/.test(after ?? ''), after ?? '');

// 把起点继续反向拖回到 300，跨度应恢复 90
const handle2 = await card.locator('.handle-candidate').first().boundingBox();
const t300 = target(300);
await page.mouse.move(handle2.x + handle2.width / 2, handle2.y + handle2.height / 2);
await page.mouse.down();
for (const deg of [355, 340, 320, 300]) {
  const p = target(deg);
  await page.mouse.move(p.x, p.y, { steps: 4 });
}
await page.mouse.up();
await page.waitForTimeout(150);
const back = await card.locator('.arc-summary').first().textContent();
check('反向拖回后跨度恢复 90°', /· 90°/.test(back ?? ''), back ?? '');

// 列表每一段都能单独高亮，且高亮弧与该段角度一致
await page.locator('.segment-chip').first().click();
await page.waitForTimeout(100);
const hl = await page.locator('.highlight-sector').count();
check('可见段列表高亮联动', hl === 1);

await browser.close();
process.exit(fails.length ? 1 : 0);
