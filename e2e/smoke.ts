// 交互冒烟测试(本地验证用,不进构建):
// node --experimental-strip-types e2e/smoke.ts
import { chromium } from 'playwright-core';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';

function findChromium(): string {
  const roots = [
    path.join(os.homedir(), 'Library/Caches/ms-playwright'),
    path.join(os.homedir(), '.cache/ms-playwright'),
  ];
  for (const root of roots) {
    if (!fs.existsSync(root)) continue;
    const dir = fs.readdirSync(root).filter((d) => d.startsWith('chromium-')).sort().pop();
    if (!dir) continue;
    const candidates = [
      path.join(root, dir, 'chrome-mac', 'Chromium.app', 'Contents', 'MacOS', 'Chromium'),
      path.join(root, dir, 'chrome-mac-arm64', 'Google Chrome for Testing.app', 'Contents', 'MacOS', 'Google Chrome for Testing'),
      path.join(root, dir, 'chrome-linux', 'chrome'),
    ];
    for (const bin of candidates) {
      if (fs.existsSync(bin)) return bin;
    }
  }
  throw new Error('未找到 Playwright 缓存的 Chromium');
}

const URL = process.env.PUZZLE_URL ?? 'http://localhost:5199/';

let failures = 0;
function expect(name: string, cond: boolean, detail = ''): void {
  if (cond) {
    console.log(`  ✓ ${name}`);
  } else {
    failures++;
    console.error(`  ✗ ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

const browser = await chromium.launch({ executablePath: findChromium() });
const page = await browser.newPage({ viewport: { width: 1400, height: 950 } });
await page.goto(URL);
await page.waitForSelector('canvas');
await page.waitForTimeout(400);

const status = () => page.locator('#status').innerText();

console.log('题一交互:');
// 1. 检查合法动作(初始应有 4 个)
await page.click('#btn-check');
expect('初始局面列出 4 个合法动作', (await status()).includes('4 个合法动作'), await status());

// 2. 点击 T1 横托(被挡),状态应报 E
const box1 = await page.locator('canvas').boundingBox();
if (!box1) throw new Error('canvas 无尺寸');
// T1 横带中部
await page.mouse.click(box1.x + 340, box1.y + 330);
await page.waitForTimeout(200);
expect('点被挡托盘能报出拦截杯 E', (await status()).includes('E'), await status());

// 3. 提示:按当前状态给出首步(BFS 最短路径,首步可能是 T2 或 T3)
await page.click('#btn-hint');
const hintText = await status();
expect('提示按当前状态给出可执行首步', hintText.includes('提示(按当前状态)') && /T[23]/.test(hintText), hintText);
expect('提示附带剩余步数', hintText.includes('距目标还有'), hintText);

// 4. 非法拖动 T1:向右拖 80px,应回弹并报错
await page.mouse.move(box1.x + 340, box1.y + 330);
await page.mouse.down();
await page.mouse.move(box1.x + 420, box1.y + 330, { steps: 8 });
await page.mouse.up();
await page.waitForTimeout(500);
expect('非法抽动回弹并说明原因', (await status()).includes('挡住') || (await status()).includes('不合法'), await status());

// 5. 合法拖动 T2 竖托向下一格(在 x≈420 列, y≈230 附近的 F/E 带子)
await page.mouse.move(box1.x + 415, box1.y + 200);
await page.mouse.down();
await page.mouse.move(box1.x + 415, box1.y + 310, { steps: 10 });
await page.mouse.up();
await page.waitForTimeout(600);
expect('T2 抽出成功', (await status()).includes('抽到第 1 格'), await status());
expect('撤销按钮已启用', await page.locator('#btn-undo').isEnabled());

// 6. 撤销后按钮再次可用逻辑(撤销一次后仍有历史?不,只一步→禁用)
await page.click('#btn-undo');
await page.waitForTimeout(400);
expect('撤销后回到初始,撤销按钮禁用', !(await page.locator('#btn-undo').isEnabled()));

// 7. 重来按钮
await page.mouse.move(box1.x + 415, box1.y + 200);
await page.mouse.down();
await page.mouse.move(box1.x + 415, box1.y + 310, { steps: 10 });
await page.mouse.up();
await page.waitForTimeout(500);
await page.click('#btn-reset');
await page.waitForTimeout(400);
expect('重来后撤销禁用且提示初始状态', !(await page.locator('#btn-undo').isEnabled()));

// 8. 长杯点击转向(A 胶囊中心相对画布约 (248,294))
await page.mouse.click(box1.x + 248, box1.y + 294);
await page.waitForTimeout(500);
const rotText = await status();
expect('点长杯 A 可转向', rotText.includes('长杯 A 转向'), rotText);
await page.click('#btn-reset');
await page.waitForTimeout(400);

console.log('题二死局:');
await page.selectOption('#puzzle-select', 'p2');
await page.waitForTimeout(400);
await page.click('#btn-check');
expect('题二报告无合法动作(死局)', (await status()).includes('没有任何合法'), await status());
await page.click('#btn-hint');
expect('题二提示按当前状态无解', (await status()).includes('无解'), await status());
// 撤销/重来在死局仍可用
await page.click('#btn-reset');
expect('死局可重来', (await status()).includes('初始局面'), await status());

await page.screenshot({ path: '/tmp/p2.png' });
await browser.close();

console.log(`\n交互冒烟结果:${failures === 0 ? '全部通过' : `${failures} 项失败`}`);
process.exit(failures === 0 ? 0 : 1);
