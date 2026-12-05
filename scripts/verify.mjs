// 端到端校验：启动系统 Chrome，加载校样应用，导出排版摘要/截图/PDF，
// 并自动验证临界脚注跨页、缩放不影响分页、点击联动、分页标记与撤销、无空白页。
// 用法：node scripts/verify.mjs [baseUrl]
import { chromium } from 'playwright-core';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(__dirname, '..', 'verify-out');
fs.mkdirSync(OUT, { recursive: true });

const BASE = process.argv[2] ?? 'http://localhost:4173';
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

const log = (...a) => console.log('[verify]', ...a);
const failures = [];
function check(name, cond, extra = '') {
  const ok = !!cond;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? '  ::  ' + extra : ''}`);
  if (!ok) failures.push(name);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function setRange(page, ariaLabel, value) {
  await page.locator(`input[aria-label="${ariaLabel}"]`).evaluate((el, v) => {
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    setter.call(el, String(v));
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }, value);
  await page.waitForFunction(
    ({ label, v }) => {
      const el = document.querySelector(`input[aria-label="${label}"]`);
      return el && Number(el.value) === Number(v) && window.__proof?.settings;
    },
    { label: ariaLabel, v: String(value) },
    { timeout: 5000 },
  );
  await sleep(120); // 等字体补测与重排提交
}

function summarize(p) {
  const L = p.layout;
  const g = L.geometry;
  return {
    doc: p.work.id,
    settings: { paper: p.settings.paper, marginMm: p.settings.marginMm, fontSize: p.settings.fontSize, zoom: p.settings.zoom },
    contentW: Math.round(g.contentW),
    contentH: Math.round(g.contentH),
    pageCount: L.pages.length,
    pages: L.pages.map((pg) => ({
      i: pg.index + 1,
      breakId: pg.breakId ?? null,
      bodyH: Math.round(pg.bodyH),
      footH: Math.round(pg.footChromeH + pg.fnTopGap),
      totalH: Math.round(pg.totalH),
      overflow: pg.totalH > g.contentH + 1,
      empty: pg.segs.length === 0,
      segs: pg.segs.map(
        (s) =>
          `${s.blockId}[${s.start}-${s.end}]${s.atomicWhole ? '*atom' : ''}${s.contBefore ? '↑' : ''}${s.contAfter ? '↓' : ''}`,
      ),
      footnotes: pg.footnotes.map((f) => `#${f.number}:${f.noteId}@${f.blockId}`),
    })),
  };
}

function pageOfNote(summary, noteId) {
  return summary.pages.find((p) => p.footnotes.some((f) => f.includes(`:${noteId}@`)))?.i ?? null;
}
function pageOfBlockCite(proof, blockId, noteId) {
  const L = proof.layout;
  for (const pg of L.pages) {
    for (const s of pg.segs) {
      if (s.blockId !== blockId) continue;
      const m = proof.metrics.blocks[blockId];
      for (let li = s.start; li <= s.end; li++) {
        if (m.lines[li].cites.some((c) => c.noteId === noteId)) return pg.index + 1;
      }
    }
  }
  return null;
}

const browser = await chromium.launch({ executablePath: CHROME, headless: true });
const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
const page = await context.newPage();
const consoleErrors = [];
page.on('console', (msg) => {
  if (msg.type() === 'error') consoleErrors.push(msg.text());
});
page.on('pageerror', (err) => consoleErrors.push('PAGEERROR: ' + err.message));
page.on('response', (r) => {
  if (r.status() >= 400) consoleErrors.push(`HTTP ${r.status()} ${r.url()}`);
});

await page.goto(BASE, { waitUntil: 'networkidle' });
await page.waitForFunction(() => window.__proof?.layout?.pages?.length > 0, null, { timeout: 15000 });
await sleep(300);

/* ---------- 初始：讲义一 A4 20mm 16px ---------- */
await setRange(page, '正文字号像素', 16);
let proof = await page.evaluate(() => window.__proof);
let sum16 = summarize(proof);
fs.writeFileSync(path.join(OUT, 'dump-d1-16.json'), JSON.stringify(sum16, null, 2));
log('D1 @16px\n' + JSON.stringify(sum16, null, 1));
await page.locator('.zoom-sizer').screenshot({ path: path.join(OUT, 'd1-16-pages.png') }).catch(() => {});
await page.screenshot({ path: path.join(OUT, 'd1-16-view.png') });

check('初始至少 3 页', sum16.pageCount >= 3, `pages=${sum16.pageCount}`);
check('没有空页', sum16.pages.every((p) => !p.empty));
check('没有页面超出内容高度', sum16.pages.every((p) => !p.overflow), sum16.pages.filter((p) => p.overflow).map((p) => p.i).join(','));
check('每页脚注编号在页内去重', sum16.pages.every((p) => new Set(p.footnotes).size === p.footnotes.length));

/* DOM 实际渲染溢出检查：zoom=100 时逐页核对内容不超出纸面 */
await setRange(page, '预览缩放百分比', 100);
const overflowSheets = await page.evaluate(() => {
  const bad = [];
  document.querySelectorAll('.sheet').forEach((s, i) => {
    if (s.scrollHeight > s.clientHeight + 2 || s.scrollWidth > s.clientWidth + 2) bad.push(i + 1);
  });
  return bad;
});
check('所有校样页 DOM 内容不超出纸张', overflowSheets.length === 0, `overflow pages=${overflowSheets.join(',')}`);
await setRange(page, '预览缩放百分比', 82);

const tightCitePage16 = pageOfBlockCite(proof, 'd1-tight', 'd1-n-tight');
const tightNotePage16 = pageOfNote(sum16, 'd1-n-tight');
log(`临界引用行在第 ${tightCitePage16} 页；临界脚注在第 ${tightNotePage16} 页`);

/* ---------- 切到 17px：临界脚注应跨页重算 ---------- */
await setRange(page, '正文字号像素', 17);
proof = await page.evaluate(() => window.__proof);
let sum17 = summarize(proof);
fs.writeFileSync(path.join(OUT, 'dump-d1-17.json'), JSON.stringify(sum17, null, 2));
log('D1 @17px\n' + JSON.stringify(sum17, null, 1));
await page.locator('.zoom-sizer').screenshot({ path: path.join(OUT, 'd1-17-pages.png') }).catch(() => {});

const tightCitePage17 = pageOfBlockCite(proof, 'd1-tight', 'd1-n-tight');
const tightNotePage17 = pageOfNote(sum17, 'd1-n-tight');
log(`17px：临界引用行在第 ${tightCitePage17} 页；临界脚注在第 ${tightNotePage17} 页`);

check(
  '16px 时临界引用与脚注同页',
  tightCitePage16 === tightNotePage16 && tightCitePage16 != null,
  `cite=${tightCitePage16} note=${tightNotePage16}`,
);
check(
  '17px 时临界脚注被挤到下一页并重算',
  tightNotePage17 != null && tightNotePage17 > tightNotePage16,
  `note16=${tightNotePage16} note17=${tightNotePage17} cite17=${tightCitePage17}`,
);
const renderedFs17 = await page.evaluate(() => {
  const el = document.querySelector('.sheet .blk-p');
  return el ? parseFloat(getComputedStyle(el).fontSize) : null;
});
check('校样正文真实渲染为所选 17px（测量与渲染同字号）', Math.abs((renderedFs17 ?? 0) - 17) < 0.6, `computed=${renderedFs17}`);
await setRange(page, '预览缩放百分比', 100);
const overflow17 = await page.evaluate(() => {
  const bad = [];
  document.querySelectorAll('.sheet').forEach((s, i) => {
    if (s.scrollHeight > s.clientHeight + 2 || s.scrollWidth > s.clientWidth + 2) bad.push(i + 1);
  });
  return bad;
});
check('17px 下所有校样页 DOM 不溢出', overflow17.length === 0, `pages=${overflow17.join(',')}`);
check('17px 后仍无空页/溢出', sum17.pages.every((p) => !p.empty && !p.overflow));

/* 回到 16，确认来回切换稳定 */
await setRange(page, '正文字号像素', 16);
const back = summarize(await page.evaluate(() => window.__proof));
check('切回 16px 排版恢复一致', back.pageCount === sum16.pageCount && pageOfNote(back, 'd1-n-tight') === tightNotePage16,
  `pages ${back.pageCount} vs ${sum16.pageCount}, note page ${pageOfNote(back, 'd1-n-tight')} vs ${tightNotePage16}`);

/* ---------- 缩放只改外观，不改分页 ---------- */
const pagesAtZoomBase = (await page.evaluate(() => window.__proof.layout.pages.length));
await setRange(page, '预览缩放百分比', 60);
const w60 = await page.locator('.sheet').first().evaluate((el) => el.getBoundingClientRect().width);
await setRange(page, '预览缩放百分比', 120);
const w120 = await page.locator('.sheet').first().evaluate((el) => el.getBoundingClientRect().width);
const pagesAtZoom120 = await page.evaluate(() => window.__proof.layout.pages.length);
check('缩放不改变页数', pagesAtZoomBase === pagesAtZoom120, `pages ${pagesAtZoomBase}->${pagesAtZoom120}`);
check('缩放确实改变视觉尺寸', w120 > w60 * 1.8, `w60=${Math.round(w60)} w120=${Math.round(w120)}`);
await setRange(page, '预览缩放百分比', 82);

/* ---------- 点击脚注条目 → 原稿选中对应段落 ---------- */
await page.locator('.fn-entry-page').first().click();
await sleep(400);
const fnSel = await page.evaluate(() => {
  const el = document.querySelector('.manuscript-pane .ms-block.is-selected');
  return el?.dataset.msBlockId ?? null;
});
const firstFnBlock = await page.evaluate(() => document.querySelector('.fn-entry-page')?.dataset.blockId ?? null);
check('点击页底脚注回到对应正文段落', fnSel === firstFnBlock && fnSel != null, `selected=${fnSel} expected=${firstFnBlock}`);

/* 点击正文上标 → 原稿选中 */
const citeBlock = await page.evaluate(() => document.querySelector('.sheet [data-cite-instance]')?.closest('[data-block-id]')?.dataset.blockId ?? null);
await page.locator('.sheet [data-cite-instance]').first().click();
await sleep(400);
const citeSel = await page.evaluate(() => document.querySelector('.manuscript-pane .ms-block.is-selected')?.dataset.msBlockId ?? null);
check('点击预览脚注上标回到正文', citeSel === citeBlock, `selected=${citeSel} expected=${citeBlock}`);

/* 点击换页胶囊 → 下一页首段 */
const pill = page.locator('.gap-pill:not(.gap-pill-break)').first();
const pillTarget = await pill.getAttribute('data-gap-page');
await pill.click();
await sleep(400);
const gapSel = await page.evaluate(() => document.querySelector('.manuscript-pane .ms-block.is-selected')?.dataset.msBlockId ?? null);
const expectedGapBlock = await page.evaluate((idx) => window.__proof.layout.pages[Number(idx)]?.firstBlockId ?? null, pillTarget);
check('点击换页胶囊定位下一页首段', gapSel === expectedGapBlock, `selected=${gapSel} expected=${expectedGapBlock}`);

/* ---------- 讲义二：手动分页碰撞 + 删除/撤销 ---------- */
await page.locator('.doc-tab', { hasText: '递归与分治' }).click();
await page.waitForFunction(() => window.__proof?.work?.id === 'd2' && window.__proof.layout?.pages?.length > 0, null, { timeout: 8000 });
await sleep(300);
await setRange(page, '正文字号像素', 16);
let d2 = summarize(await page.evaluate(() => window.__proof));
fs.writeFileSync(path.join(OUT, 'dump-d2.json'), JSON.stringify(d2, null, 2));
log('D2\n' + JSON.stringify(d2, null, 1));
await page.locator('.zoom-sizer').screenshot({ path: path.join(OUT, 'd2-pages.png') }).catch(() => {});
await page.screenshot({ path: path.join(OUT, 'd2-view.png') });

check('讲义二没有空页（含文档开头标记）', d2.pages.every((p) => !p.empty));
check('开头分页标记未产生白页', !d2.pages.some((p) => p.breakId === 'd2-b-start'), JSON.stringify(d2.pages.map((p) => p.breakId)));
const collidePage = d2.pages.find((p) => p.breakId === 'd2-b-collide');
check('碰撞示例标记存在于某页页末', !!collidePage, `break pages=${d2.pages.map((p) => p.breakId).filter(Boolean)}`);
const d2PageCountWithMarker = d2.pageCount;

/* 删除碰撞标记 → 重排；碰撞点与自然分页重合时页数/边界应完全一致，且无空页 */
await page.locator('[data-ms-break-id="d2-b-collide"] .ms-break-del').click();
await sleep(300);
const d2del = summarize(await page.evaluate(() => window.__proof));
fs.writeFileSync(path.join(OUT, 'dump-d2-nomarker.json'), JSON.stringify(d2del, null, 2));
check('删除标记后标记消失', !await page.locator('[data-ms-break-id="d2-b-collide"]').count());
check('删除后无空页', d2del.pages.every((p) => !p.empty));
check(
  '碰撞标记与自然分页重合：删除后页数不变（无白页）',
  d2del.pageCount === d2PageCountWithMarker,
  `with=${d2PageCountWithMarker} without=${d2del.pageCount}`,
);
const boundaryBlock = (s) => s.pages[0]?.segs[s.pages[0].segs.length - 1]?.split('[')[0];
check('碰撞边界都是例题前的 d2-p-merge-intro', boundaryBlock(d2) === 'd2-p-merge-intro' && boundaryBlock(d2del) === 'd2-p-merge-intro',
  `marker=${boundaryBlock(d2)} nomarker=${boundaryBlock(d2del)}`);

/* 撤销 → 标记回来，排版恢复 */
await page.locator('button[title^="撤销"]').click();
await sleep(300);
check('撤销后分页标记恢复', await page.locator('[data-ms-break-id="d2-b-collide"]').count() === 1);
const d2undo = summarize(await page.evaluate(() => window.__proof));
check('撤销后碰撞标记重新挂到页末', d2undo.pages.some((p) => p.breakId === 'd2-b-collide'));

/* 在某段后插入新标记 → 无空页；再撤销 */
const targetBlock = 'd2-p-end';
await page.locator(`[data-ms-block-id="${targetBlock}"] .ms-insert-break`).click();
await sleep(300);
const d2ins = summarize(await page.evaluate(() => window.__proof));
const chipCount = await page.locator('.ms-break').count();
check('插入标记后芯片数量增加', chipCount === 3, `chips=${chipCount}`);
check('插入标记后仍无空页/溢出', d2ins.pages.every((p) => !p.empty && !p.overflow));
await page.locator('button[title^="撤销"]').click();
await sleep(200);
check('再次撤销移除新标记', (await page.locator('.ms-break').count()) === 2);

/* ---------- 讲义三：重复脚注同页只一份 ---------- */
await page.locator('.doc-tab', { hasText: '动量与碰撞' }).click();
await page.waitForFunction(() => window.__proof?.work?.id === 'd3', null, { timeout: 8000 });
await sleep(300);
const d3 = summarize(await page.evaluate(() => window.__proof));
fs.writeFileSync(path.join(OUT, 'dump-d3.json'), JSON.stringify(d3, null, 2));
log('D3\n' + JSON.stringify(d3, null, 1));
check('讲义三至少 2 页', d3.pageCount >= 2, `pages=${d3.pageCount}`);
const impulsePage = pageOfNote(d3, 'd3-n-impulse');
const impulseCites = [];
{
  const proof3 = await page.evaluate(() => window.__proof);
  for (const pg of proof3.layout.pages) {
    for (const s of pg.segs) {
      if (s.blockId !== 'd3-p-impulse') continue;
      const m = proof3.metrics.blocks['d3-p-impulse'];
      for (let li = s.start; li <= s.end; li++) {
        if (m.lines[li].cites.some((c) => c.noteId === 'd3-n-impulse')) impulseCites.push(pg.index + 1);
      }
    }
  }
}
log(`d3-n-impulse 引用所在页=${JSON.stringify(impulseCites)}，脚注条目所在页=${impulsePage}`);
check('同一注释多次引用时页内只放一份', d3.pages.every((p) => p.footnotes.filter((f) => f.includes('d3-n-impulse')).length <= 1));
await page.locator('.zoom-sizer').screenshot({ path: path.join(OUT, 'd3-pages.png') }).catch(() => {});

/* ---------- 纸张切换 Letter ---------- */
await page.locator('.seg-btn', { hasText: 'Letter' }).click();
await sleep(300);
const letter = summarize(await page.evaluate(() => window.__proof));
check('切到 Letter 后纸张宽度变化', Math.abs(letter.contentW - Math.round((215.9 - 2 * 20) * 96 / 25.4)) <= 2, `contentW=${letter.contentW}`);
check('Letter 排版无空页/溢出', letter.pages.every((p) => !p.empty && !p.overflow));
await page.screenshot({ path: path.join(OUT, 'd3-letter-view.png') });

/* ---------- 打印 PDF：A4 讲义一 与 Letter 讲义二 ---------- */
await page.locator('.doc-tab', { hasText: '平衡查找树' }).click();
await page.waitForFunction(() => window.__proof?.work?.id === 'd1', null, { timeout: 8000 });
await page.locator('.seg-btn', { hasText: 'A4' }).click();
await setRange(page, '正文字号像素', 16);
await sleep(200);
const pdfA4 = path.join(OUT, 'print-d1-a4.pdf');
await page.pdf({ path: pdfA4, preferCSSPageSize: true, printBackground: true });
check('A4 PDF 生成', fs.existsSync(pdfA4) && fs.statSync(pdfA4).size > 20000, `${fs.statSync(pdfA4).size}B`);

await page.locator('.doc-tab', { hasText: '递归与分治' }).click();
await page.waitForFunction(() => window.__proof?.work?.id === 'd2', null, { timeout: 8000 });
await page.locator('.seg-btn', { hasText: 'Letter' }).click();
await sleep(200);
const pdfLetter = path.join(OUT, 'print-d2-letter.pdf');
await page.pdf({ path: pdfLetter, preferCSSPageSize: true, printBackground: true });
check('Letter PDF 生成', fs.existsSync(pdfLetter) && fs.statSync(pdfLetter).size > 20000);

/* 控制台错误（忽略 favicon 类资源噪音） */
const realErrors = consoleErrors.filter((e) => !/favicon|Download the React DevTools|404.*favicon/i.test(e) && !/\/favicon\.ico/.test(e));
check('浏览器控制台无错误', realErrors.length === 0, realErrors.slice(0, 5).join(' | '));

await browser.close();

fs.writeFileSync(path.join(OUT, 'result.json'), JSON.stringify({ failures }, null, 2));
if (failures.length) {
  console.error(`\n${failures.length} 项断言失败: ${failures.join('; ')}`);
  process.exit(1);
}
console.log('\n全部校验通过 ✅');
