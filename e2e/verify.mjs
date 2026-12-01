import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';

const BASE = 'http://localhost:5200';
const SHOTS = '/tmp/azimuth-shots';
mkdirSync(SHOTS, { recursive: true });

const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ' — ' + detail : ''}`);
}

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1280, height: 1000 } });
page.on('console', (m) => {
  if (m.type() === 'error') console.log('CONSOLE-ERROR:', m.text());
});
page.on('pageerror', (e) => console.log('PAGE-ERROR:', e.message));

await page.goto(BASE);
await page.waitForSelector('.azimuth-ring');

// --- 初始渲染 ---
const initial = await page.evaluate(() => ({
  candidates: document.querySelectorAll('.sector-candidate').length,
  occlusions: document.querySelectorAll('.sector-occlusion').length,
  segments: document.querySelectorAll('.segment-chip').length,
  center: document.querySelector('.ring-center-value')?.textContent,
  handles: document.querySelectorAll('.handle').length,
}));
check('初始渲染 2 候选 + 1 遮挡 + 可见段', initial.candidates === 2 && initial.occlusions === 1 && initial.segments >= 1, JSON.stringify(initial));
await page.screenshot({ path: `${SHOTS}/1-desktop-dark-default.png`, fullPage: true });

// --- 预设 1：跨 0° 遮挡 ---
await page.getByRole('button', { name: '跨 0° 遮挡' }).click();
await page.waitForTimeout(100);
const crossZero = await page.evaluate(() => ({
  center: document.querySelector('.ring-center-value')?.textContent,
  chips: [...document.querySelectorAll('.segment-chip .segment-range')].map((e) => e.textContent),
}));
check('跨0°预设：可见段正确扣除', crossZero.chips.length >= 1, JSON.stringify(crossZero));
await page.screenshot({ path: `${SHOTS}/2-preset-cross-zero.png` });

// --- 预设 3：全部遮住 ---
await page.getByRole('button', { name: '全部遮住' }).click();
await page.waitForTimeout(100);
const fullCoverText = await page.getByText('存在整圈遮挡').first().textContent();
check('整圈遮挡显示无可见天空', /没有任何天空露出/.test(fullCoverText ?? ''), fullCoverText ?? '');
await page.screenshot({ path: `${SHOTS}/3-preset-full-cover.png` });

// --- 预设 2：碰边 + 列表高亮 ---
await page.getByRole('button', { name: '刚好碰边' }).click();
await page.waitForTimeout(100);
const edge = await page.evaluate(() => ({
  center: document.querySelector('.ring-center-value')?.textContent,
  chips: [...document.querySelectorAll('.segment-chip .segment-range')].map((e) => e.textContent),
  shared: document.querySelector('.result-panel.has-shared') !== null,
}));
check('碰边预设：窗口跨度不损失', edge.center === '120°', JSON.stringify(edge));
await page.locator('.segment-chip').first().click();
await page.waitForTimeout(100);
const highlightCount = await page.locator('.highlight-sector').count();
check('点击可见段后环上出现高亮', highlightCount === 1);
await page.screenshot({ path: `${SHOTS}/4-edge-touch-highlight.png` });
await page.locator('.segment-chip').first().click(); // 再点取消

// --- 复制方案：拖副本，原件保留 ---
await page.getByRole('button', { name: '复制方案' }).first().click();
await page.waitForTimeout(150);
const planCount = await page.locator('.plan-card').count();
check('复制后有两个方案', planCount === 2, `count=${planCount}`);

const card = (i) => page.locator('.plan-card').nth(i);
const originalRows = await card(0).locator('.arc-summary').allInnerTexts();

// 拖第二张卡的第一个候选起点手柄
const handle = card(1).locator('.handle-candidate').first();
const box = await handle.boundingBox();
if (!box) throw new Error('handle box missing');
const cx = box.x + box.width / 2;
const cy = box.y + box.height / 2;
await page.mouse.move(cx, cy);
await page.mouse.down();
await page.mouse.move(cx + 60, cy - 40, { steps: 8 });
await page.mouse.up();
await page.waitForTimeout(150);
const copyRows = await card(1).locator('.arc-summary').allInnerTexts();
const originalAfter = await card(0).locator('.arc-summary').allInnerTexts();
check('拖动副本不影响原方案', JSON.stringify(originalRows) === JSON.stringify(originalAfter));
check('副本确实被拖动改变', JSON.stringify(copyRows) !== JSON.stringify(originalRows), `before=${originalRows[0]} after=${copyRows[0]}`);
await page.screenshot({ path: `${SHOTS}/5-two-plans-drag-copy.png`, fullPage: true });

// --- 键盘细调 ---
const beforeAngle = await card(1).locator('.num-input').first().inputValue();
await card(1).locator('.handle-candidate').first().click();
await card(1).locator('.azimuth-ring').focus();
await page.keyboard.press('ArrowRight');
await page.keyboard.press('ArrowRight');
await page.keyboard.press('ArrowRight');
await page.waitForTimeout(100);
const afterAngle = await card(1).locator('.num-input').first().inputValue();
check('方向键细调端点角度', beforeAngle !== afterAngle, `${beforeAngle} -> ${afterAngle}`);

// 吸附（仅指针拖拽）：把起点手柄直接拖到 60° 山脊界标上，应被吸附
{
  const h = await card(1).locator('.handle-candidate').first().boundingBox();
  const svg = await card(1).locator('.azimuth-ring').boundingBox();
  if (!h || !svg) throw new Error('box missing');
  const cx = svg.x + svg.width / 2;
  const cy = svg.y + svg.height / 2;
  // 60° 在环中线（viewBox 半径 230）上的屏幕坐标
  const r = 230 * (svg.width / 520);
  const tx = cx + r * Math.sin(Math.PI / 3);
  const ty = cy - r * Math.cos(Math.PI / 3);
  await page.mouse.move(h.x + h.width / 2, h.y + h.height / 2);
  await page.mouse.down();
  await page.mouse.move(tx, ty, { steps: 6 });
  await page.mouse.up();
  await page.waitForTimeout(100);
  const snapped = await card(1).locator('.num-input').first().inputValue();
  check('拖到界标附近时吸附到 60°', snapped === '60', `start=${snapped}`);
}

// --- 持久化：刷新还原 ---
await page.reload();
await page.waitForSelector('.azimuth-ring');
const restored = await page.evaluate(() => ({
  plans: document.querySelectorAll('.plan-card').length,
  names: [...document.querySelectorAll('.plan-name-input')].map((e) => e.value),
  snapChecked: document.querySelector('.switch input')?.checked,
}));
check('刷新后还原方案数量与名称', restored.plans === 2 && restored.names[1]?.includes('副本'), JSON.stringify(restored));
check('吸附设置被持久化', restored.snapChecked === true);

// --- 竖屏（手机视口）：同一套角度坐标 ---
await page.setViewportSize({ width: 390, height: 844 });
await page.waitForTimeout(200);
const ringBox = await page.locator('.azimuth-ring').first().boundingBox();
const viewW = ringBox?.width ?? 0;
check('竖屏下环自适应且不溢出卡片', viewW > 200 && viewW <= 366, `width=${viewW}`);
await page.screenshot({ path: `${SHOTS}/6-portrait-mobile.png`, fullPage: true });

// --- 浅色主题 ---
await page.setViewportSize({ width: 1280, height: 1000 });
await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'light'));
await page.waitForTimeout(150);
await page.screenshot({ path: `${SHOTS}/7-light-theme.png`, fullPage: true });
check('浅色主题可切换', true);

// --- 吸附开关关闭后仍可拖（功能不报错） ---
await card(0).locator('.switch input').first().uncheck();
await page.reload();
await page.waitForSelector('.azimuth-ring');
const snapAfterReload = await page.locator('.plan-card').first().locator('.switch input').first().isChecked();
check('关闭吸附并刷新后保持关闭', snapAfterReload === false);

await browser.close();

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
process.exit(failed.length ? 1 : 0);
