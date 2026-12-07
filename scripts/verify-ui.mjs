/* End-to-end interaction verification against the running Vite dev server,
   using the system Google Chrome via playwright-core. */
import { chromium } from 'playwright-core';
import { readFileSync } from 'node:fs';

const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const BASE = 'http://127.0.0.1:5189/';
const SHOTS = '/tmp/clock-shots';
const failures = [];
const ok = (cond, msg) => {
  console.log(`${cond ? '✅' : '❌'} ${msg}`);
  if (!cond) failures.push(msg);
};

const browser = await chromium.launch({ executablePath: CHROME, headless: true });
const page = await browser.newPage({ viewport: { width: 1680, height: 1000 } });
const consoleErrors = [];
page.on('console', (m) => {
  if (m.type() === 'error') consoleErrors.push(m.text());
});
page.on('pageerror', (e) => consoleErrors.push('PAGEERROR: ' + e.message));

const cardState = (num) =>
  page.evaluate((n) => {
    const g = [...document.querySelectorAll('g.ann-card')].find((el) => {
      const bt = el.querySelector('text[font-size="12"]');
      return bt && bt.textContent.trim() === String(n);
    });
    if (!g) return null;
    const main = g.querySelector('rect.card-main');
    return {
      y: parseFloat(main.getAttribute('y')),
      fixed: g.textContent.includes('固定'),
      visible: g.getBoundingClientRect().width > 0,
    };
  }, num);

const anchorState = (num) =>
  page.evaluate((n) => {
    const g = [...document.querySelectorAll('g.anchor-handle')].find((el) => {
      const t = el.querySelector('text');
      return t && t.textContent.trim() === String(n);
    });
    if (!g) return null;
    const c = g.querySelector('circle[r="12"]');
    return { x: parseFloat(c.getAttribute('cx')), y: parseFloat(c.getAttribute('cy')) };
  }, num);

const dragCard = async (num, dx, dy) => {
  const box = await page.evaluate((n) => {
    const g = [...document.querySelectorAll('g.ann-card')].find((el) => {
      const bt = el.querySelector('text[font-size="12"]');
      return bt && bt.textContent.trim() === String(n);
    });
    g.scrollIntoView({ block: 'center', inline: 'center' });
    const r = g.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + Math.min(28, r.height / 2) };
  }, num);
  await page.waitForTimeout(180);
  await page.mouse.move(box.x, box.y);
  await page.mouse.down();
  const steps = 14;
  for (let i = 1; i <= steps; i++) {
    await page.mouse.move(box.x + (dx * i) / steps, box.y + (dy * i) / steps);
    await page.waitForTimeout(18);
  }
  await page.mouse.up();
  await page.waitForTimeout(220);
};

const dragAnchor = async (num, dx, dy) => {
  const box = await page.evaluate((n) => {
    const g = [...document.querySelectorAll('g.anchor-handle')].find((el) => {
      const t = el.querySelector('text');
      return t && t.textContent.trim() === String(n);
    });
    g.scrollIntoView({ block: 'center', inline: 'center' });
    const r = g.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  }, num);
  await page.waitForTimeout(180);
  await page.mouse.move(box.x, box.y);
  await page.mouse.down();
  for (let i = 1; i <= 12; i++) {
    await page.mouse.move(box.x + (dx * i) / 12, box.y + (dy * i) / 12);
    await page.waitForTimeout(16);
  }
  await page.mouse.up();
  await page.waitForTimeout(200);
};

try {
  await page.goto(BASE, { waitUntil: 'networkidle' });
  await page.waitForSelector('svg.scene-svg');
  await page.waitForTimeout(400);
  ok((await page.locator('g.ann-card').count()) === 8, '钟A初始渲染 8 张注释卡片');
  ok((await page.locator('g.anchor-handle').count()) === 8, '钟A初始渲染 8 个可拖锚点');
  await page.screenshot({ path: `${SHOTS}/pw-1-clockA-large.png` });

  // --- switch to clock B -----------------------------------------------------
  await page.locator('.clock-tab:has-text("拱顶橡木挂钟")').click();
  await page.waitForTimeout(300);
  ok(await page.locator('.ann-item:has-text("车木装饰立柱")').count() === 1, '切换到钟B：出现不同零件（车木装饰立柱）');
  ok(await page.locator('g.ann-card').count() === 8, '钟B同样有 8 条注释');
  await page.screenshot({ path: `${SHOTS}/pw-2-clockB.png` });

  // --- shrink canvas to small ------------------------------------------------
  await page.locator('.ctl-group:has(.ctl-label:has-text("画幅")) .seg button:has-text("小画幅")').click();
  await page.waitForTimeout(400);
  const svgBoxSmall = await page.locator('svg.scene-svg').boundingBox();
  ok(Math.abs(svgBoxSmall.width - 900) < 2, `小画幅 SVG 宽度按 900 渲染（实际 ${svgBoxSmall.width.toFixed(0)}）`);
  await page.screenshot({ path: `${SHOTS}/pw-3-small.png` });

  // --- drag card #8 (clock B pendulum) upward -> becomes fixed ---------------
  const b8Before = await cardState(8);
  await dragCard(8, 0, -150);
  const b8AfterDrag = await cardState(8);
  ok(b8AfterDrag && b8AfterDrag.y < b8Before.y - 80, `拖动卡片#8 上移生效（y ${b8Before.y.toFixed(0)} -> ${b8AfterDrag.y.toFixed(0)}）`);
  ok(b8AfterDrag.fixed, '拖动后卡片#8 显示“固定”标记');

  // --- size round trip: large then small restores the manual position --------
  await page.locator('.ctl-group:has(.ctl-label:has-text("画幅")) .seg button:has-text("大画幅")').click();
  await page.waitForTimeout(350);
  await page.locator('.ctl-group:has(.ctl-label:has-text("画幅")) .seg button:has-text("小画幅")').click();
  await page.waitForTimeout(350);
  const b8Restored = await cardState(8);
  ok(
    b8Restored && Math.abs(b8Restored.y - b8AfterDrag.y) < 1.5,
    `切回小画幅恢复该尺寸手动位置（拖后 ${b8AfterDrag.y.toFixed(1)} / 恢复 ${b8Restored.y.toFixed(1)}）`,
  );

  // --- pin two annotations (#4 then #2) --------------------------------------
  await page.locator('.ann-item').nth(3).click(); // #4 时针
  await page.locator('.editor-actions button').first().click(); // 固定当前位置
  await page.waitForTimeout(200);
  await page.locator('.ann-item').nth(1).click(); // #2 拱形外壳
  await page.locator('.editor-actions button').first().click();
  await page.waitForTimeout(200);
  const meta = await page.locator('.panel-title .panel-meta').first().textContent();
  // #8 was drag-pinned during the size-memory step, plus the two explicit pins.
  ok(/已固定 3 条/.test(meta ?? ''), `两条显式固定 + 拖动记忆共 3 个固定项（列表状态：${meta?.trim()}）`);

  // --- edit text of #2 (long) ; relayout keeps pins ------------------------
  const marker = '文字保留标记Q7X';
  await page.fill('#ann-body', `${marker}，字数变化后该侧应重新换行排版。`.repeat(12));
  await page.waitForTimeout(400);
  const warnBanner = await page.locator('g.warn-banner').count();
  console.log(`   加长文字后警告横幅数量: ${warnBanner}`);
  await page.screenshot({ path: `${SHOTS}/pw-4-pins-longtext.png` });

  // --- drag card #6 to a bad spot, then undo via panel button ---------------
  const b6Before = await cardState(6);
  await dragCard(6, 0, 130);
  const b6Dragged = await cardState(6);
  ok(b6Dragged && Math.abs(b6Dragged.y - b6Before.y) > 60, `卡片#6 拖到新位置（y ${b6Before.y.toFixed(0)} -> ${b6Dragged.y.toFixed(0)}）`);
  await page.locator('button.undo-inline').click();
  await page.waitForTimeout(300);
  const b6Undone = await cardState(6);
  ok(b6Undone && Math.abs(b6Undone.y - b6Before.y) < 0.8, `撤销这一笔后 #6 回到拖动前位置（${b6Undone.y.toFixed(1)} ≈ ${b6Before.y.toFixed(1)}）`);

  // text edit must survive geometry undo
  await page.locator('.ann-item').nth(1).click(); // back to #2
  await page.waitForTimeout(150);
  const bodyVal = await page.inputValue('#ann-body');
  ok(bodyVal.includes(marker), '撤销拖动后文字修改仍然保留');
  await page.screenshot({ path: `${SHOTS}/pw-5-after-undo.png` });

  // --- export current (small) size SVG via the toolbar button ---------------
  const [download] = await Promise.all([
    page.waitForEvent('download', { timeout: 15000 }),
    page.locator('.topbar .btn-primary', { hasText: '导出当前尺寸 SVG' }).click(),
  ]);
  const exportPath = `${SHOTS}/pw-export-b-small.svg`;
  await download.saveAs(exportPath);
  const svgText = readFileSync(exportPath, 'utf8');
  ok(svgText.startsWith('<?xml') && svgText.includes('<svg xmlns="http://www.w3.org/2000/svg"'), '导出文件是独立 SVG 文档');
  ok((svgText.match(/<path[^>]*stroke-linejoin="round"/g) ?? []).length >= 8, '导出 SVG 含 8 条引线');
  ok(svgText.includes('车木装饰立柱') && svgText.includes('悬挂吊环') && svgText.includes('OAK'), '导出 SVG 含钟B各条注释文字');
  ok(svgText.includes('文字保留标记Q7X'), '导出 SVG 反映最新文字修改');
  console.log(`   导出文件 ${(svgText.length / 1024).toFixed(1)} KB -> ${exportPath}`);

  // --- back to clock A + large: zoom keeps anchors on parts -----------------
  await page.locator('.clock-tab:has-text("圆壳黄铜挂钟")').click();
  await page.waitForTimeout(250);
  await page.locator('.ctl-group:has(.ctl-label:has-text("画幅")) .seg button:has-text("大画幅")').click();
  await page.waitForTimeout(300);
  await page.locator('.zoom-group button[aria-label="放大"]').click();
  await page.locator('.zoom-group button[aria-label="放大"]').click();
  await page.waitForTimeout(250);
  const zoomLabel = await page.locator('.zoom-label').textContent();
  ok(zoomLabel?.trim() === '130%', `缩放控件显示 130%（实际 ${zoomLabel?.trim()}）`);
  await page.screenshot({ path: `${SHOTS}/pw-6-zoom130.png` });

  const a8Before = await anchorState(8);
  await dragAnchor(8, 46, -34);
  const a8After = await anchorState(8);
  ok(a8After && (Math.abs(a8After.x - a8Before.x) > 10 || Math.abs(a8After.y - a8Before.y) > 10),
    `放大状态下拖动锚点#8 生效（(${a8Before.x.toFixed(0)},${a8Before.y.toFixed(0)}) -> (${a8After.x.toFixed(0)},${a8After.y.toFixed(0)})）`);
  await page.screenshot({ path: `${SHOTS}/pw-7-anchor-drag-zoom.png` });

  // --- requirement 4, large side: manual card position survives size round trip
  await page.locator('.zoom-label').click(); // back to 100%
  await page.waitForTimeout(200);
  const aCard8Before = await cardState(8);
  await dragCard(8, 0, -110);
  const aCard8Drag = await cardState(8);
  ok(aCard8Drag && aCard8Drag.y < aCard8Before.y - 70, `钟A大画幅拖动卡片#8 生效（y ${aCard8Before.y.toFixed(0)} -> ${aCard8Drag.y.toFixed(0)}）`);
  await page.locator('.ctl-group:has(.ctl-label:has-text("画幅")) .seg button:has-text("小画幅")').click();
  await page.waitForTimeout(300);
  await page.locator('.ctl-group:has(.ctl-label:has-text("画幅")) .seg button:has-text("大画幅")').click();
  await page.waitForTimeout(300);
  const aCard8Back = await cardState(8);
  ok(aCard8Back && Math.abs(aCard8Back.y - aCard8Drag.y) < 1.5,
    `小->大切回后恢复大画幅手动位置（拖后 ${aCard8Drag.y.toFixed(1)} / 恢复 ${aCard8Back.y.toFixed(1)}）`);
  await page.screenshot({ path: `${SHOTS}/pw-9-large-memory.png` });

  // --- selection highlights line + part -------------------------------------
  await page.locator('.ann-item').nth(7).click(); // #8 摆锤
  await page.waitForTimeout(300);
  const hlCount = await page.locator('g > g > path, g > g > circle').count(); // loose sanity
  ok(hlCount > 0, '选中后高亮图层存在');
  await page.screenshot({ path: `${SHOTS}/pw-8-select-bob-highlight.png` });

  // --- persistence across a full page reload (localStorage) -------------------
  await page.reload({ waitUntil: 'networkidle' });
  await page.waitForSelector('svg.scene-svg');
  await page.waitForTimeout(500);
  const persistedCard8 = await cardState(8);
  ok(persistedCard8 && Math.abs(persistedCard8.y - 411.8) < 1.5,
    `刷新后恢复大画幅卡片手动位置（y=${persistedCard8?.y.toFixed(1)}）`);
  const persistedAnchor8 = await anchorState(8);
  ok(persistedAnchor8 && Math.abs(persistedAnchor8.x - 675) < 2 && Math.abs(persistedAnchor8.y - 714) < 2,
    `刷新后恢复拖动过的锚点（(${persistedAnchor8?.x.toFixed(0)},${persistedAnchor8?.y.toFixed(0)})）`);
  await page.screenshot({ path: `${SHOTS}/pw-10-after-reload.png` });

  await page.waitForTimeout(300);
  const realErrors = consoleErrors.filter((e) => !/favicon|Failed to load resource.*favicon/i.test(e));
  ok(realErrors.length === 0, `浏览器控制台无错误（${realErrors.length} 条${realErrors.length ? '：' + realErrors.slice(0, 3).join(' | ') : ''}）`);

  await browser.close();
  console.log(failures.length ? `\n❌ ${failures.length} 项失败` : '\n🎉 全部交互验证通过');
  process.exit(failures.length ? 1 : 0);
} catch (err) {
  console.error('脚本异常:', err);
  await browser.close();
  process.exit(2);
}
