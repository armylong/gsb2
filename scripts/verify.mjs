// 端到端校验：用本机 Chrome（puppeteer-core）验证基线测量、选择、对比、试排闭环、样稿切换与 CSV 下载。
// 用法：先启动 `npm run dev`（5199），再 `node scripts/verify.mjs`
import puppeteer from 'puppeteer-core';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const URL = 'http://127.0.0.1:5199/';
const SHOT_DIR = path.join(os.tmpdir(), 'baseline-proofer-shots');
const DL_DIR = path.join(os.tmpdir(), 'baseline-proofer-downloads');
fs.mkdirSync(SHOT_DIR, { recursive: true });
fs.mkdirSync(DL_DIR, { recursive: true });
for (const f of fs.readdirSync(DL_DIR)) fs.rmSync(path.join(DL_DIR, f), { force: true });

const results = [];
function check(name, cond, detail = '') {
  results.push({ name, ok: !!cond, detail: String(detail).slice(0, 500) });
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? `  — ${String(detail).slice(0, 220)}` : ''}`);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitState(page, pred, timeout = 12000, label = 'state') {
  const t0 = Date.now();
  const isFn = typeof pred === 'function';
  const src = isFn ? pred.toString() : pred;
  while (Date.now() - t0 < timeout) {
    const ok = await page.evaluate(({ src, isFn }) => {
      try {
        const s = window.__proofer?.state;
        if (!s) return false;
        if (isFn) return new Function('s', `return (${src})(s);`)(s);
        return new Function('s', `return (${src});`)(s);
      } catch (e) {
        return false;
      }
    }, { src, isFn });
    if (ok) return true;
    await sleep(120);
  }
  throw new Error(`waitState timeout: ${label}`);
}

const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: true,
  args: ['--no-sandbox', '--disable-gpu', '--force-color-profile=srgb'],
  defaultViewport: { width: 1440, height: 900, deviceScaleFactor: 1 },
});
const page = await browser.newPage();
const consoleErrors = [];
page.on('console', (msg) => {
  if (msg.type() === 'error') consoleErrors.push(msg.text().slice(0, 300));
});
page.on('pageerror', (err) => consoleErrors.join(' | ') && consoleErrors.push(`PAGEERROR: ${err.message}`));

try {
  await page.goto(URL, { waitUntil: 'networkidle0', timeout: 30000 });
  await waitState(page, 's.metrics.left && s.metrics.left.lines.length > 5 && s.metrics.right.lines.length > 5', 15000, 'initial metrics');
  await sleep(500);

  // ---------- 1. 测量合理性：默认样稿右栏正文行距应 ≈ 24px（15 × 1.6） ----------
  const sanity = await page.evaluate(() => {
    const s = window.__proofer.state;
    const out = {};
    for (const col of ['left', 'right']) {
      const m = s.metrics[col];
      out[col] = {
        blocks: m.blocks.length,
        lines: m.lines.length,
        height: Math.round(m.height),
        bodyPitches: m.blocks
          .filter((b) => b.kind === 'body')
          .flatMap((b) => b.lines.map((l) => l.pitch).filter((p) => p != null)),
      };
    }
    return out;
  });
  console.log('sanity', JSON.stringify(sanity));
  const rightBody1 = await page.evaluate(() => {
    const m = window.__proofer.state.metrics.right;
    const b = m.blocks.find((x) => x.id === 'R-body-1');
    return b.lines.map((l) => ({ i: l.lineIndex, y: l.baselineY, pitch: l.pitch, text: l.text.slice(0, 12) }));
  });
  console.log('R-body-1 lines', JSON.stringify(rightBody1, null, 0));
  const pitches = rightBody1.map((l) => l.pitch).filter((p) => p != null);
  const pitchOk = pitches.every((p) => Math.abs(p - 24) < 0.9);
  check('逐行基线间距 = 真实行高（右栏正文 ≈24px）', pitchOk, `pitches=${JSON.stringify(pitches)}`);
  check('两栏都测到了标题/正文/小字/图', sanity.left.blocks >= 7 && sanity.right.blocks >= 7,
    `left blocks=${sanity.left.blocks}, right=${sanity.right.blocks}, lines L/R=${sanity.left.lines}/${sanity.right.lines}`);

  // 独立交叉验证：用块首探针校准 + 仅主字体字符聚类，与 App 结果就近比对
  const cross = await page.evaluate(() => {
    const sheet = document.querySelector('[data-col="right"]');
    const block = sheet.querySelector('[data-block-id="R-body-1"]');
    const oy = sheet.getBoundingClientRect().top + sheet.clientTop;
    const blockCs = getComputedStyle(block);
    const baseFs = parseFloat(blockCs.fontSize);
    const host = document.createElement('div');
    host.style.cssText = 'position:fixed;left:-9999px;top:0;visibility:hidden;';
    const d = document.createElement('div');
    d.style.fontWeight = blockCs.fontWeight;
    d.style.fontSize = blockCs.fontSize;
    d.style.fontFamily = blockCs.fontFamily;
    d.textContent = 'Hg国';
    host.appendChild(d);
    document.body.appendChild(host);
    const tn = d.firstChild;
    const rr = document.createRange();
    rr.selectNodeContents(tn);
    const rect = rr.getClientRects()[0];
    const probe = document.createElement('i');
    probe.style.cssText = 'display:inline-block;width:0;height:0;font-size:0;line-height:0;';
    const pr = document.createRange();
    pr.setStart(tn, 0);
    pr.collapse(true);
    pr.insertNode(probe);
    const ascent = probe.getBoundingClientRect().bottom - rect.top;
    host.remove();

    const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
    let n;
    const est = [];
    while ((n = walker.nextNode())) {
      const pcs = getComputedStyle(n.parentElement);
      const fs = parseFloat(pcs.fontSize);
      const va = pcs.verticalAlign;
      if (Math.abs(fs - baseFs) > 0.6 || (va !== 'baseline' && va !== '' && va !== 'normal')) continue;
      const t = n.textContent;
      for (let i = 0; i < t.length; i++) {
        const r = document.createRange();
        r.setStart(n, i);
        r.setEnd(n, i + 1);
        const rc = r.getBoundingClientRect();
        if (rc.width > 0) est.push(rc.top - oy + ascent);
      }
    }
    est.sort((a, b) => a - b);
    const clusters = [];
    for (const y of est) {
      const c = clusters.find((c) => Math.abs(c.y - y) < 2.2);
      if (c) {
        c.ys.push(y);
        c.y = c.ys.reduce((a, b) => a + b, 0) / c.ys.length;
      } else clusters.push({ y, ys: [y] });
    }
    const independent = clusters.map((c) => +c.y.toFixed(2));
    const appY = window.__proofer.state.metrics.right.blocks
      .find((b) => b.id === 'R-body-1')
      .lines.map((l) => l.baselineY);
    const diffs = appY.map((y) => Math.min(...independent.map((z) => Math.abs(z - y))));
    return { ascent, independent, appY, maxDiff: Math.max(...diffs), countMatch: independent.length === appY.length };
  });
  console.log('cross-check', JSON.stringify(cross));
  check(
    'App 基线与独立探针校准结果一致（行数一致且 <0.6px）',
    cross.countMatch && cross.maxDiff < 0.6,
    `counts ${cross.independent.length}/${cross.appY.length}, maxDiff=${cross.maxDiff.toFixed(3)}`,
  );

  await page.screenshot({ path: path.join(SHOT_DIR, '01-default.png') });

  // ---------- 2. 真实鼠标点击文字行 → 选择锚点 ----------
  const clickTarget = await page.evaluate(() => {
    const s = window.__proofer.state;
    const sheet = document.querySelector('[data-col="right"]');
    const r = sheet.getBoundingClientRect();
    const line = s.metrics.right.lines.find((l) => l.blockId === 'R-body-1');
    return { x: r.left + 90, y: r.top + line.baselineY - 6, key: line.key };
  });
  await page.mouse.click(clickTarget.x, clickTarget.y);
  await sleep(300);
  const selAfterClick = await page.evaluate(() => window.__proofer.state.selection);
  check('点击真实文字行后选中锚点落在 R-body-1', selAfterClick?.blockId === 'R-body-1', JSON.stringify(selAfterClick));

  // ---------- 3. 左栏整栏试排 → 闭环对齐 ----------
  await page.click('.col-card-left .snap-actions .btn-primary');
  await waitState(page, 's.cols.left.snap && s.cols.left.snap.rows.length > 0', 8000, 'snap plan');
  await sleep(900); // 等试排后重新测量
  const snapVerify = await page.evaluate(() => {
    const s = window.__proofer.state;
    const plan = s.cols.left.snap;
    const m = s.metrics.left;
    const o = s.grid.origin + s.cols.left.originShift;
    let maxOff = 0; const perBlock = [];
    for (const [bid, ov] of Object.entries(plan.overrides)) {
      const b = m.blocks.find((x) => x.id === bid);
      if (!b) continue;
      let bm = 0;
      for (const l of b.lines) {
        const k = Math.round((l.baselineY - o) / s.grid.pitch);
        bm = Math.max(bm, Math.abs(l.baselineY - (o + k * s.grid.pitch)));
      }
      maxOff = Math.max(maxOff, bm);
      perBlock.push({ bid, lines: b.lines.length, pad: ov.padBeforePx, pitch: ov.pitchPx, maxOff: +bm.toFixed(2) });
    }
    const audits = window.__proofer.state; // audits not exposed; check DOM audit tab later
    return { totalAdded: plan.totalAddedPx, grids: plan.totalGridUnits, verified: plan.verifiedMaxOffset, maxOff, perBlock,
      rows: plan.rows.map((r) => ({ id: r.blockId, n: r.lines, from: r.pitchFrom, to: r.pitchTo, lead: r.leadingAddedPx, pad: r.padAddedPx })) };
  });
  console.log('snap verify', JSON.stringify(snapVerify, null, 1));
  check('试排后目标行实测基线全部落在网格 ±1.2px', snapVerify.maxOff < 1.2, `maxOff=${snapVerify.maxOff}`);
  check('试排报告记录了消耗留白', snapVerify.totalAdded > 0 && snapVerify.grids > 0,
    `+${snapVerify.totalAdded}px ≈ ${snapVerify.grids} 格`);
  check('试排包含多行块的行距提升或段前补白', snapVerify.perBlock.some((b) => (b.pitch && b.pitch > 0) || b.pad > 0),
    JSON.stringify(snapVerify.perBlock));
  check('整栏试排覆盖图注文本行', snapVerify.perBlock.some((b) => b.bid === 'L-caption'),
    snapVerify.perBlock.map((b) => b.bid).join(','));
  await page.screenshot({ path: path.join(SHOT_DIR, '02-snap-left.png') });

  // ---------- 4. 改右栏字号 → 变动对比找到首次脱节行 ----------
  const sliderInfo = await page.evaluate(() => {
    const card = document.querySelector('.col-card-right');
    const input = card.querySelector('input[type=range]'); // 第一个：正文字号
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    setter.call(input, '18');
    input.dispatchEvent(new Event('input', { bubbles: true }));
    return { before: input.value };
  });
  await waitState(page, 's.compares.right && s.compares.right.driftAfter >= 1', 10000, 'compare drift');
  await sleep(700);
  const cmp = await page.evaluate(() => {
    const c = window.__proofer.state.compares.right;
    return {
      driftBefore: c.driftBefore,
      driftAfter: c.driftAfter,
      firstWorsen: c.firstWorsen ? {
        blockId: c.firstWorsen.blockId,
        line: c.firstWorsen.lineIndex + 1,
        before: c.firstWorsen.beforeHit ? +c.firstWorsen.beforeHit.delta.toFixed(2) : null,
        after: +c.firstWorsen.afterHit.delta.toFixed(2),
      } : null,
      rowsChanged: c.rows.filter((r) => r.beforeHit && Math.abs(r.afterHit.delta - r.beforeHit.delta) > 0.4).length,
    };
  });
  console.log('compare', JSON.stringify(cmp));
  check('字号 15→18 后对比引擎定位到首次脱节行', !!cmp.firstWorsen, JSON.stringify(cmp.firstWorsen));
  check('对比列出了变化行', cmp.rowsChanged > 0, `changedRows=${cmp.rowsChanged}`);
  // 画布上应有首次脱节标记
  const firstMarker = await page.evaluate(() => !!document.querySelector('.col-right .line-badge.is-first'));
  check('画布首次脱节行有脉冲标记', firstMarker);
  await page.screenshot({ path: path.join(SHOT_DIR, '03-compare.png') });

  // 切到对比 Dock 截图
  await page.evaluate(() => {
    const btns = [...document.querySelectorAll('.dock-head .segmented button')];
    btns.find((b) => b.textContent.includes('变动对比')).click();
  });
  await sleep(400);
  await page.screenshot({ path: path.join(SHOT_DIR, '04-compare-dock.png') });

  // ---------- 5. 样稿切换 ----------
  async function selectSample(id) {
    await page.evaluate((sid) => {
      const sel = document.querySelector('.sample-picker select');
      const setter = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value').set;
      setter.call(sel, sid);
      sel.dispatchEvent(new Event('change', { bubbles: true }));
    }, id);
    await waitState(page, `s.sampleId === '${id}' && s.metrics.left.lines.length > 0`, 10000, `sample ${id}`);
    await sleep(400);
  }

  await selectSample('long-title');
  const longTitle = await page.evaluate(() => {
    const m = window.__proofer.state.metrics;
    const lt = m.left.blocks.find((b) => b.id === 'L-title');
    const rt = m.right.blocks.find((b) => b.id === 'R-title');
    return { leftTitleLines: lt.lines.length, rightTitleLines: rt.lines.length, mode: window.__proofer.state.mode };
  });
  check('长标题样稿标题真实折成 ≥2 行（打印宽度）', longTitle.leftTitleLines >= 2 && longTitle.rightTitleLines >= 2,
    JSON.stringify(longTitle));
  await page.screenshot({ path: path.join(SHOT_DIR, '05-long-title.png'), fullPage: true });

  await selectSample('one-line');
  const oneLine = await page.evaluate(() => {
    const m = window.__proofer.state.metrics;
    const counts = m.left.blocks.filter((b) => b.kind === 'body').map((b) => b.lines.length);
    return { bodyLineCounts: counts, min: Math.min(...counts) };
  });
  check('不足一行样稿存在单行正文块', oneLine.min === 1, JSON.stringify(oneLine));

  await selectSample('different-origin');
  const originDiff = await page.evaluate(() => {
    const s = window.__proofer.state;
    const ml = s.metrics.left, mr = s.metrics.right;
    // 左栏网格相位 +12：取两条首基线偏移对比
    const firstL = ml.lines[0], firstR = mr.lines[0];
    const oL = s.grid.origin + s.cols.left.originShift;
    const oR = s.grid.origin + s.cols.right.originShift;
    const dL = firstL.baselineY - (Math.round((firstL.baselineY - oL) / s.grid.pitch) * s.grid.pitch + oL);
    const dR = firstR.baselineY - (Math.round((firstR.baselineY - oR) / s.grid.pitch) * s.grid.pitch + oR);
    return { shiftL: s.cols.left.originShift, shiftR: s.cols.right.originShift, dL: +dL.toFixed(2), dR: +dR.toFixed(2) };
  });
  check('两栏起点不同样稿：左栏 shift=+12 且各自按本栏相位计算', originDiff.shiftL === 12 && originDiff.shiftR === 0,
    JSON.stringify(originDiff));

  await selectSample('marks-stress');
  await page.click('.col-card-left .snap-actions .btn-primary');
  await waitState(page, 's.cols.left.snap', 8000, 'marks snap');
  await sleep(900);
  const audit = await page.evaluate(() => {
    // 切到审计 tab 读取 DOM
    const btns = [...document.querySelectorAll('.dock-head .segmented button')];
    btns.find((b) => b.textContent.includes('覆盖审计')).click();
    return new Promise((resolve) => setTimeout(() => {
      const text = document.querySelector('.dock-body')?.innerText ?? '';
      const issues = [...document.querySelectorAll('.audit-issue')].map((el) => el.textContent.trim());
      resolve({ text: text.slice(0, 600), issues });
    }, 300));
  });
  console.log('audit issues', JSON.stringify(audit.issues));
  check('小字/突起符号样稿试排后覆盖审计无 bad 问题', !audit.issues.some((i) => i.includes('块框重叠')),
    audit.issues.join(' | ') || '审计通过');
  await page.screenshot({ path: path.join(SHOT_DIR, '06-marks-audit.png') });

  // 回到默认样稿，验证锁定交互
  await selectSample('course-drift');
  const lockTest = await page.evaluate(() => {
    document.querySelector('.col-right .col-head-actions .btn-icon').click();
    return true;
  });
  await sleep(300);
  const lockedState = await page.evaluate(() => window.__proofer.state.cols.right.lock);
  check('锁住右栏后状态为 locked', lockedState === true);
  const sliderDisabled = await page.evaluate(() => {
    const card = document.querySelector('.col-card-right');
    const inputs = [...card.querySelectorAll('input[type=range]')];
    return inputs.every((i) => i.disabled);
  });
  check('锁定后右栏所有滑块禁用', sliderDisabled);
  // 左栏仍可操作
  const leftEnabled = await page.evaluate(() => {
    const card = document.querySelector('.col-card-left');
    const inputs = [...card.querySelectorAll('input[type=range]')];
    return inputs.some((i) => !i.disabled);
  });
  check('锁定右栏不影响左栏编辑', leftEnabled);

  // ---------- 6. CSV：内容钩子 + 真实下载按钮 ----------
  const csvContent = await page.evaluate(() => window.__proofer.buildCsv());
  const csvLines = csvContent.split('\r\n');
  check(
    'CSV 内容含中文表头与双栏逐行记录',
    csvContent.includes('基线偏移Δ(px,正=偏下)') && csvContent.includes('样稿') && csvLines.length > 20,
    `${csvLines.length} 行`,
  );

  let cdpOk = true;
  try {
    const client = await page.createCDPSession();
    await client.send('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: DL_DIR });
  } catch (e) {
    cdpOk = false;
    console.log('CDP download behavior unavailable:', e.message);
  }
  const beforeFiles = new Set(fs.readdirSync(DL_DIR));
  await page.click('.topbar .btn-primary');
  let csvPath = null;
  for (let i = 0; i < 50; i += 1) {
    await sleep(200);
    const files = fs.readdirSync(DL_DIR).filter((f) => f.endsWith('.csv') && !beforeFiles.has(f));
    if (files.length) {
      csvPath = path.join(DL_DIR, files.sort()[0]);
      break;
    }
  }
  check('点击下载按钮真实产出 CSV 文件（CDP 目录）', cdpOk && !!csvPath, csvPath ?? '未检测到下载文件');
  if (csvPath) {
    const buf = fs.readFileSync(csvPath);
    const hasBom = buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf;
    const text = buf.toString('utf8');
    check('下载文件带 UTF-8 BOM 且内容完整', hasBom && text.includes('左栏') && text.includes('右栏'),
      `${path.basename(csvPath)} · ${buf.length} bytes · BOM=${hasBom}`);
    console.log('CSV head:\n' + text.slice(0, 360));
  }

  // ---------- 7. 控制台错误 ----------
  await sleep(300);
  const realErrors = consoleErrors.filter((e) => !e.includes('Failed to load resource') && !e.includes('favicon'));
  check('浏览器控制台无 JS 错误', realErrors.length === 0, realErrors.slice(0, 5).join(' || '));

  await page.screenshot({ path: path.join(SHOT_DIR, '07-final.png') });
} catch (err) {
  console.error('VERIFY SCRIPT ERROR:', err);
  try {
    await page.screenshot({ path: path.join(SHOT_DIR, 'error.png'), fullPage: true });
  } catch {}
  process.exitCode = 1;
} finally {
  await browser.close();
}

const failed = results.filter((r) => !r.ok);
console.log(`\n==== ${results.length - failed.length}/${results.length} checks passed ====`);
if (failed.length) {
  console.log('FAILED:', failed.map((f) => f.name).join('; '));
  process.exitCode = 1;
}
console.log('screenshots:', SHOT_DIR);
console.log('downloads:', DL_DIR);
