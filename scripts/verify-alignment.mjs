// 需求 4 的对齐验证：基线版 vs 优化版，相同视口尺寸、相同种子数据、
// 相同确定性帧号与抽屉滚动位置，验证优化版没有改变：
//   - 动画像素（颜色画布 FNV 哈希，帧 120 填充期与帧 300 滚动期）
//   - 文字内容（抽屉全文 + 各选择器文案 + 章节标题）
//   - 边界与几何（~40 个关键元素的 getBoundingClientRect + 边框/圆角/字号/颜色）
//   - 整屏截图像素差异（pngjs，含舞台区与抽屉区分区统计 + diff 图 + 并排图）
// 产物：evidence/records/alignment.json + evidence/shots/align-*.png
import fs from 'node:fs';
import path from 'node:path';
import { PNG } from 'pngjs';
import {
  startServer,
  openBrowserSession,
  navigate,
  writeRecord,
  SHOT_DIR,
  RECORD_DIR,
} from './lib/harness.mjs';
import { sleep } from './lib/cdp.mjs';

const PORT = 4188;
const server = await startServer(PORT);
const base = server.baseUrl;
console.log('[align] server', base);

const URLS = {
  baseline: `${base}/baseline/baseline.html`,
  optimized: `${base}/optimized/`,
};
const PORTS = { baseline: 9355, optimized: 9356 };
const FRAMES = [120, 300];
const SCROLL_Y = 1400;

const PREPARE_EXPR = `(async () => {
  await window.__lab.openDoc('long');
  await window.__lab.wait(300);
  window.__lab.freezeForAlignment();
  const hashes = {};
  for (const f of ${JSON.stringify(FRAMES)}) hashes['f' + f] = window.__lab.setFrame(f).hash;
  // 两轮慢速扫到底再回顶：让 content-visibility 章节全部完成首次布局并记住尺寸
  const el = document.getElementById('drawer-scroll');
  for (let pass = 0; pass < 2; pass++) {
    const max0 = el.scrollHeight - el.clientHeight;
    for (let y = 0; y <= max0; y += 100) { el.scrollTop = y; await new Promise(r => setTimeout(r, 16)); }
    el.scrollTop = el.scrollHeight - el.clientHeight;
    await new Promise(r => setTimeout(r, 120));
    el.scrollTop = 0;
    await new Promise(r => setTimeout(r, 80));
  }
  window.__lab.setScroll(${SCROLL_Y});
  await window.__lab.wait(600);
  // 回到核对帧（扫滚不影响画布，但确保哈希对应同一帧）
  const hash300 = window.__lab.setFrame(300).hash;
  const snap = window.__lab.alignmentSnapshot();
  return { hashes: { ...hashes, f300: hash300 }, snap };
})()`;

// 同一个 Chrome 会话、同一个标签页顺序跑两个构建产物，
// 消除跨进程光栅化差异；视口/指标/注入监测器只设置一次。
const session = await openBrowserSession({ variant: 'align', port: 9355, headless: true });
const { cdp } = session;
const runs = {};
try {
  for (const variant of ['baseline', 'optimized']) {
    await navigate(cdp, URLS[variant]);
    const prepared = await cdp.eval(PREPARE_EXPR);
    await sleep(200);
    const shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
    const shotFile = path.join(SHOT_DIR, `align-${variant}.png`);
    fs.writeFileSync(shotFile, Buffer.from(shot.data, 'base64'));
    runs[variant] = { variant, prepared, shotFile };
    console.log(`[align:${variant}] hash=`, prepared.hashes, 'screenshot', shotFile);
  }
} finally {
  await session.close();
}

const B = runs.baseline.prepared.snap;
const O = runs.optimized.prepared.snap;

// ---------- 几何 / 样式 / 文案逐项比对 ----------
const comparisons = [];
const selectors = new Set([...Object.keys(B.boxes), ...Object.keys(O.boxes)]);
const STYLE_FIELDS = ['display', 'position', 'fontSize', 'color', 'borderWidth', 'borderColor', 'borderRadius', 'background'];
let geoFail = 0;
let styleFail = 0;
let textFail = 0;

for (const sel of selectors) {
  const bb = B.boxes[sel];
  const ob = O.boxes[sel];
  const item = { selector: sel };
  if (!bb || !ob) {
    item.box = { missing: { baseline: !!bb, optimized: !!ob } };
    item.boxPass = false;
    geoFail += 1;
    comparisons.push(item);
    continue;
  }
  const delta = {
    dx: Math.round((ob.x - bb.x) * 100) / 100,
    dy: Math.round((ob.y - bb.y) * 100) / 100,
    dw: Math.round((ob.w - bb.w) * 100) / 100,
    dh: Math.round((ob.h - bb.h) * 100) / 100,
  };
  const maxDelta = Math.max(Math.abs(delta.dx), Math.abs(delta.dy), Math.abs(delta.dw), Math.abs(delta.dh));
  item.box = { baseline: bb, optimized: ob, delta, maxDelta };
  item.boxPass = maxDelta <= 1;
  if (!item.boxPass) geoFail += 1;

  const sb = B.styles[sel] || {};
  const so = O.styles[sel] || {};
  const styleDiffs = {};
  for (const f of STYLE_FIELDS) {
    if (String(sb[f]) !== String(so[f])) styleDiffs[f] = { baseline: sb[f], optimized: so[f] };
  }
  item.styleDiffs = styleDiffs;
  item.stylePass = Object.keys(styleDiffs).length === 0;
  if (!item.stylePass) styleFail += 1;

  const tb = B.text[sel] || '';
  const to = O.text[sel] || '';
  item.textEqual = tb === to;
  if (!item.textEqual) {
    textFail += 1;
    item.textBaselineHead = tb.slice(0, 160);
    item.textOptimizedHead = to.slice(0, 160);
  }
  comparisons.push(item);
}

// 全文与章节标题
const drawerTextEqual = B.drawerText === O.drawerText;
const sectionTitlesEqual = JSON.stringify(B.sectionTitles) === JSON.stringify(O.sectionTitles);
const structureEqual =
  B.figureCount === O.figureCount && B.svgNodeCount === O.svgNodeCount &&
  B.sectionTitles.length === O.sectionTitles.length;
if (!drawerTextEqual) textFail += 1;
if (!sectionTitlesEqual) textFail += 1;

// 画布哈希（核心：动画像素逐字节一致）
const hashComparisons = {};
let hashPass = true;
for (const f of FRAMES) {
  const key = `f${f}`;
  const hb = runs.baseline.prepared.hashes[key];
  const ho = runs.optimized.prepared.hashes[key];
  const equal = hb === ho;
  hashComparisons[key] = { baseline: hb, optimized: ho, equal };
  if (!equal) hashPass = false;
}
hashComparisons.f300Snapshot = { baseline: B.canvas.hash, optimized: O.canvas.hash, equal: B.canvas.hash === O.canvas.hash };
if (B.canvas.hash !== O.canvas.hash) hashPass = false;

// ---------- 截图像素 diff ----------
function readPng(file) {
  return PNG.sync.read(fs.readFileSync(file));
}
const imgB = readPng(runs.baseline.shotFile);
const imgO = readPng(runs.optimized.shotFile);
const W = Math.min(imgB.width, imgO.width);
const H = Math.min(imgB.height, imgO.height);

function diffRegion(region) {
  // region: {x,y,w,h} 或 null 全图
  const x0 = region ? Math.max(0, Math.round(region.x)) : 0;
  const y0 = region ? Math.max(0, Math.round(region.y)) : 0;
  const x1 = region ? Math.min(W, Math.round(region.x + region.w)) : W;
  const y1 = region ? Math.min(H, Math.round(region.y + region.h)) : H;
  let changed = 0;
  let total = 0;
  let sumDelta = 0;
  let maxDelta = 0;
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const i = (y * W + x) * 4;
      for (let c = 0; c < 3; c++) {
        const d = Math.abs(imgB.data[i + c] - imgO.data[i + c]);
        total += 1;
        sumDelta += d;
        if (d > 8) changed += 1;
        if (d > maxDelta) maxDelta = d;
      }
    }
  }
  const pixels = (x1 - x0) * (y1 - y0);
  return {
    region: region || 'full',
    pixels,
    changedChannelSamples: changed,
    changedPixelRatio: Math.round((changed / 3 / pixels) * 10000) / 10000,
    meanChannelDelta: Math.round((sumDelta / total) * 1000) / 1000,
    maxChannelDelta: maxDelta,
  };
}

const canvasRect = B.boxes['#color-canvas'];
const drawerRect = { x: 1440 - 460, y: 0, w: 460, h: 900 };
const pixelDiff = {
  full: diffRegion(null),
  stageCanvas: canvasRect ? diffRegion(canvasRect) : null,
  drawer: diffRegion(drawerRect),
};

// 放大 diff 图（差异通道 >8 标红，其余保留基线灰度轮廓）
const diffPng = new PNG({ width: W, height: H });
for (let i = 0; i < imgB.data.length; i += 4) {
  const dr = Math.abs(imgB.data[i] - imgO.data[i]);
  const dg = Math.abs(imgB.data[i + 1] - imgO.data[i + 1]);
  const db = Math.abs(imgB.data[i + 2] - imgO.data[i + 2]);
  const dmax = Math.max(dr, dg, db);
  if (dmax > 8) {
    diffPng.data[i] = 255;
    diffPng.data[i + 1] = 60;
    diffPng.data[i + 2] = 60;
    diffPng.data[i + 3] = 255;
  } else {
    const g = Math.round(imgB.data[i] * 0.25 + 60);
    diffPng.data[i] = g;
    diffPng.data[i + 1] = g;
    diffPng.data[i + 2] = g;
    diffPng.data[i + 3] = 255;
  }
}
fs.writeFileSync(path.join(SHOT_DIR, 'align-diff.png'), PNG.sync.write(diffPng));

// 并排图（baseline | optimized）
const side = new PNG({ width: W * 2 + 8, height: H });
for (let y = 0; y < H; y++) {
  for (let x = 0; x < W; x++) {
    const ib = (y * W + x) * 4;
    const io = (y * W + x) * 4;
    const sb = (y * side.width + x) * 4;
    const so = (y * side.width + (x + W + 8)) * 4;
    side.data[sb] = imgB.data[ib]; side.data[sb + 1] = imgB.data[ib + 1]; side.data[sb + 2] = imgB.data[ib + 2]; side.data[sb + 3] = 255;
    side.data[so] = imgO.data[io]; side.data[so + 1] = imgO.data[io + 1]; side.data[so + 2] = imgO.data[io + 2]; side.data[so + 3] = 255;
  }
}
fs.writeFileSync(path.join(SHOT_DIR, 'align-side-by-side.png'), PNG.sync.write(side));

// ---------- 结论 ----------
const pixelPass = pixelDiff.full.changedPixelRatio < 0.01 &&
  (!pixelDiff.stageCanvas || pixelDiff.stageCanvas.changedPixelRatio < 0.002);
const summary = {
  generatedAt: new Date().toISOString(),
  viewport: B.viewport,
  frameChecks: FRAMES,
  scrollY: SCROLL_Y,
  canvasHashPass: hashPass,
  hashComparisons,
  geometry: { selectors: comparisons.length, failures: geoFail, pass: geoFail === 0 },
  styles: { comparedFields: STYLE_FIELDS.length, failures: styleFail, pass: styleFail === 0 },
  text: {
    selectorFailures: textFail - (drawerTextEqual ? 0 : 1) - (sectionTitlesEqual ? 0 : 1),
    drawerTextEqual,
    sectionTitlesEqual,
    structureEqual,
    baselineSections: B.sectionTitles.length,
    optimizedSections: O.sectionTitles.length,
    baselineFigures: B.figureCount,
    optimizedFigures: O.figureCount,
    baselineSvgNodes: B.svgNodeCount,
    optimizedSvgNodes: O.svgNodeCount,
    pass: drawerTextEqual && sectionTitlesEqual && structureEqual,
  },
  pixelDiff,
  pixelPass,
  allPass: hashPass && geoFail === 0 && styleFail === 0 &&
    drawerTextEqual && sectionTitlesEqual && structureEqual && pixelPass,
  failureSelectors: comparisons.filter((c) => !c.boxPass || !c.stylePass || !c.textEqual).map((c) => ({
    selector: c.selector, boxPass: c.boxPass, stylePass: c.stylePass, textEqual: c.textEqual,
    delta: c.box?.delta, styleDiffs: c.styleDiffs,
  })),
};

writeRecord('alignment.json', { summary, comparisons, pixelDiff });
console.log('\n[align] 画布哈希:', JSON.stringify(hashComparisons, null, 1));
console.log('[align] 几何失败', geoFail, '样式失败', styleFail, '文案失败', textFail);
console.log('[align] 像素 diff:', JSON.stringify(pixelDiff, null, 1));
console.log('[align] ALL PASS =', summary.allPass);
await server.close();
if (!summary.allPass) {
  console.error('[align] 对齐校验未通过，见 evidence/records/alignment.json');
  process.exit(1);
}
