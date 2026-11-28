// 视觉走查:node --experimental-strip-types e2e/visual.ts
import { chromium } from 'playwright-core';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';

function findChromium(): string {
  const root = path.join(os.homedir(), 'Library/Caches/ms-playwright');
  const dir = fs.readdirSync(root).filter((d) => d.startsWith('chromium-')).sort().pop()!;
  return path.join(root, dir, 'chrome-mac-arm64', 'Google Chrome for Testing.app', 'Contents', 'MacOS', 'Google Chrome for Testing');
}

const browser = await chromium.launch({ executablePath: findChromium() });
const page = await browser.newPage({ viewport: { width: 1400, height: 950 } });
await page.goto('http://localhost:5199/');
await page.waitForSelector('canvas');
const box = await page.locator('canvas').boundingBox();
if (!box) throw new Error('no canvas');
const at = (x: number, y: number) => ({ x: box.x + x, y: box.y + y });

await page.waitForTimeout(400);
await page.screenshot({ path: '/tmp/v1-initial.png' });

// 长杯转向
let p = at(248, 294);
await page.mouse.click(p.x, p.y);
await page.waitForTimeout(600);
await page.screenshot({ path: '/tmp/v2-rotated.png' });
await page.click('#btn-reset');
await page.waitForTimeout(500);

// 非法拖动 T1,在松手前截图(红色落点)
p = at(292, 294);
await page.mouse.move(p.x, p.y);
await page.mouse.down();
await page.mouse.move(p.x + 80, p.y, { steps: 6 });
await page.waitForTimeout(150);
await page.screenshot({ path: '/tmp/v3-invalid-drag.png' });
await page.mouse.up();
await page.waitForTimeout(400);

// 完整解局:T2 下 → T1 右 → T3 下 → T4 下
async function drag(x1: number, y1: number, x2: number, y2: number): Promise<void> {
  const a = at(x1, y1);
  const b = at(x2, y2);
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move(b.x, b.y, { steps: 10 });
  await page.mouse.up();
  await page.waitForTimeout(550);
}
await drag(367, 162, 367, 272); // T2
await drag(292, 294, 400, 294); // T1
await drag(184, 110, 184, 220); // T3
await drag(92, 202, 92, 310);   // T4
await page.waitForTimeout(400);
await page.screenshot({ path: '/tmp/v4-solved.png' });
console.log('goal banner:', await page.locator('#goal-banner').innerText());
console.log('status:', await page.locator('#status').innerText());

// 撤销两步,检查托盘位置和(若有)朝向一起回退
await page.click('#btn-undo');
await page.click('#btn-undo');
await page.waitForTimeout(500);
await page.screenshot({ path: '/tmp/v5-undo.png' });

// 题二死局
await page.selectOption('#puzzle-select', 'p2');
await page.waitForTimeout(500);
await page.screenshot({ path: '/tmp/v6-deadlock.png' });

await browser.close();
console.log('截图完成: /tmp/v1..v6');
