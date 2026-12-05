// 真实浏览器冒烟测试（不计入单元测试套件）：验证 PointerEvent 拖拽、
// 键盘、数字框、重合、RTL 镜像、重置与量程切换在 Chromium 里端到端成立。
// 运行：node scripts/browser-smoke.mjs
import { chromium } from 'playwright-core';

const EXECUTABLE =
  process.env.CHROME_PATH ??
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const URL = process.env.TARGET_URL ?? 'http://localhost:5199/';

const assertions = [];
function check(name, cond, detail = '') {
  assertions.push({ name, ok: Boolean(cond), detail });
  if (!cond) console.error(`✗ ${name} ${detail}`);
  else console.log(`✓ ${name}`);
}

const browser = await chromium.launch({ executablePath: EXECUTABLE, headless: true });
const page = await browser.newPage({ viewport: { width: 1280, height: 1700 } });
const errors = [];
page.on('pageerror', (err) => errors.push(String(err)));
page.on('console', (msg) => {
  if (msg.type() === 'error') errors.push(msg.text());
});

await page.goto(URL, { waitUntil: 'networkidle' });

// 1. 初始读出
const tempReadout = page.getByTestId('temp-readout');
check('初始温度值', (await tempReadout.textContent()).includes('"low": -8'));

// 2. 真实指针拖拽温度低手柄（LTR）：把 -8 拖到 0
const tempLowThumb = page.locator('#temp-low-thumb');
const thumbBox = await tempLowThumb.boundingBox();
const trackBox = await page.locator('#temp .rs-track, .rs-root').first().boundingBox();
void trackBox;
await page.mouse.move(thumbBox.x + thumbBox.width / 2, thumbBox.y + thumbBox.height / 2);
await page.mouse.down();
// 向右拖 160px（轨道约 470px 对应 60 格，每格 ~7.8px，8 格 ≈ 63px；多拖到中点附近）
await page.mouse.move(thumbBox.x + thumbBox.width / 2 + 160, thumbBox.y + thumbBox.height / 2, {
  steps: 12,
});
await page.mouse.up();
const afterDrag = JSON.parse((await tempReadout.textContent()).trim());
check('LTR 指针拖动后 low 量化到整数刻度', Number.isInteger(afterDrag.low), JSON.stringify(afterDrag));
check('拖动未越过 minGap 约束', afterDrag.high - afterDrag.low >= 5, JSON.stringify(afterDrag));

// 3. 键盘：聚焦低手柄，方向键
await tempLowThumb.focus();
const beforeKey = JSON.parse((await tempReadout.textContent()).trim()).low;
await page.keyboard.press('ArrowLeft');
const afterKey = JSON.parse((await tempReadout.textContent()).trim()).low;
check('键盘左键减 1 格', afterKey === beforeKey - 1, `${beforeKey}→${afterKey}`);
check('键盘后焦点仍在原手柄', (await page.evaluate(() => document.activeElement?.id)) === 'temp-low-thumb');

// 4. 数字框字面态
const lowInput = page.locator('#temp-low-input');
await lowInput.click();
await lowInput.fill('-');
check('输入「-」时保留字面内容', (await lowInput.inputValue()) === '-');
check('未写完不进正式范围', (await tempLowThumb.getAttribute('aria-valuenow')) !== '-');
await lowInput.fill('-15');
await lowInput.press('Enter');
check('完整数字 Enter 后提交', (await tempLowThumb.getAttribute('aria-valuenow')) === '-15');

// 5. 小数步长反复拖不产生浮点尾巴
const pressureThumb = page.locator('#pressure-high-thumb');
const pBox = await pressureThumb.boundingBox();
for (let i = 0; i < 20; i++) {
  await page.mouse.move(pBox.x + pBox.width / 2, pBox.y + pBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(pBox.x + pBox.width / 2 + (i % 2 === 0 ? 120 : -120), pBox.y + pBox.height / 2, { steps: 6 });
  await page.mouse.up();
}
const pressureText = await page.getByTestId('pressure-readout').textContent();
check('小数步长结果无浮点尾巴', !/\d+\.\d{3,}/.test(pressureText), pressureText.trim());

// 6. 重合：把低压端直接填成与高压端相同
const pLowInput = page.locator('#pressure-low-input');
const pHighValue = await page.locator('#pressure-high-thumb').getAttribute('aria-valuenow');
await pLowInput.click();
await pLowInput.fill(pHighValue);
await pLowInput.press('Enter');
const sliderCount = await page.locator('#pressure-rtl, .rs-root').count();
void sliderCount;
const pressureLowNow = await page.locator('#pressure-low-thumb').getAttribute('aria-valuenow');
check('minGap=0 允许重合', pressureLowNow === pHighValue, `${pressureLowNow} vs ${pHighValue}`);
// 重合后两个手柄仍分别可聚焦
await page.locator('#pressure-low-thumb').focus();
check('重合后低手柄可聚焦', (await page.evaluate(() => document.activeElement?.id)) === 'pressure-low-thumb');
await page.locator('#pressure-high-thumb').focus();
check('重合后高手柄可聚焦', (await page.evaluate(() => document.activeElement?.id)) === 'pressure-high-thumb');

// 7. RTL 与 LTR 共享 value：读出一致
const rtlLow = await page.locator('#pressure-rtl-low-thumb').getAttribute('aria-valuenow');
const ltrLow = await page.locator('#pressure-low-thumb').getAttribute('aria-valuenow');
check('RTL 与 LTR 低端值同步', rtlLow === ltrLow, `${rtlLow} vs ${ltrLow}`);

// 8. 量程切换后出现调整说明（先重置，避免上一步的重合态恰好落在新刻度上）
await page.getByRole('button', { name: '同页全部重置', exact: true }).click();
await page.getByRole('button', { name: /切换为/ }).click();
const note = page.getByRole('status');
await note.waitFor({ timeout: 2000 });
check('量程变更给出调整说明', (await note.textContent()).includes('→'));

// 9. 同页全部重置
await page.getByRole('button', { name: '同页全部重置', exact: true }).click();
const resetTemp = JSON.parse((await tempReadout.textContent()).trim());
const resetPressure = JSON.parse((await page.getByTestId('pressure-readout').textContent()).trim());
check('温度组重置回初始值', resetTemp.low === -8 && resetTemp.high === 12, JSON.stringify(resetTemp));
check('压力组重置回初始值', resetPressure.low === 0.2 && resetPressure.high === 0.7, JSON.stringify(resetPressure));

const realErrors = errors.filter((line) => !line.includes('favicon'));
check('浏览器无未捕获错误', realErrors.length === 0, realErrors.join(' | '));

await page.screenshot({ path: '/tmp/rs-after-smoke.png', fullPage: true });
await browser.close();

const failed = assertions.filter((a) => !a.ok);
console.log(`\n${assertions.length - failed.length}/${assertions.length} 通过`);
process.exit(failed.length === 0 ? 0 : 1);
