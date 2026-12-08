// tools/analyze.mjs —— 汇总一次采集运行，产出 analysis.json
// 职责：
//  1. 归一化 LayoutShift / 应用事件 / 阶段边界，区分首屏加载 vs 用户展开
//  2. 由 100ms 几何采样计算关键区域的位移跳变（px 与发生时刻）
//  3. 汇总 Resource Timing / Node 网络日志，拆分入口 JS 与延后 chunk 字节
//  4. 用 pngjs + pixelmatch 做终态跨构建、操作前后、异常前后的像素比对
//  5. 执行可复现判定 checks（缺陷必须被复现、修复必须无显著位移、终态必须一致）

import { readFile, writeFile, readdir, stat, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PNG } from 'pngjs';
import pixelmatch from 'pixelmatch';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(__dirname, '..');
export const RUNS_ROOT = path.join(ROOT, 'artifacts', 'runs');

const median = (arr) => {
  if (!arr.length) return null;
  const s = [...arr].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
};

async function readJson(file) {
  return JSON.parse(await readFile(file, 'utf8'));
}

async function readPng(file) {
  return PNG.sync.read(await readFile(file));
}

// 返回 { ratio, mismatchPixels, width, height, bbox:{x0,y0,x1,y1}, diffFile }
export async function diffImages(imageA, imageB, diffOut) {
  const [a, b] = await Promise.all([readPng(imageA), readPng(imageB)]);
  if (a.width !== b.width || a.height !== b.height) {
    return { comparable: false, width: a.width, height: a.height, bWidth: b.width, bHeight: b.height };
  }
  const diff = new PNG({ width: a.width, height: a.height });
  const mismatchPixels = pixelmatch(a.data, b.data, diff.data, a.width, a.height, {
    threshold: 0.08,
    includeAA: false,
  });
  let x0 = a.width, y0 = a.height, x1 = -1, y1 = -1;
  for (let y = 0; y < a.height; y++) {
    for (let x = 0; x < a.width; x++) {
      const o = (y * a.width + x) * 4;
      // pixelmatch 对实质差异写红色像素
      if (diff.data[o] > 200 && diff.data[o + 1] < 110 && diff.data[o + 2] < 110) {
        if (x < x0) x0 = x; if (x > x1) x1 = x;
        if (y < y0) y0 = y; if (y > y1) y1 = y;
      }
    }
  }
  if (x1 < 0) { x0 = y0 = x1 = y1 = 0; }
  if (diffOut) await writeFile(diffOut, PNG.sync.write(diff));
  const total = a.width * a.height;
  return {
    comparable: true,
    width: a.width,
    height: a.height,
    mismatchPixels,
    ratio: mismatchPixels / total,
    bbox: { x0, y0, x1, y1 },
    diffFile: diffOut ? path.relative(path.dirname(diffOut), diffOut) : null,
  };
}

function nearestSample(samples, t) {
  if (!samples.length || t == null) return null;
  let best = samples[0];
  let bd = Infinity;
  for (const s of samples) {
    const d = Math.abs(s.t - t);
    if (d < bd) { bd = d; best = s; }
  }
  return { sample: best, deltaT: Math.round(bd * 10) / 10 };
}

// 相邻采样间最大跳变（采样 100ms，布局突变会落在一对采样之间）。
// 位置用“文档相对 top = 视口 rect.y + scrollY”，避免把用户滚动误判为布局位移；
// 高度 h 与滚动无关。
function geometryJumps(samples) {
  const out = [];
  const selectors = new Set();
  for (const s of samples) for (const k of Object.keys(s.r || {})) selectors.add(k);
  for (const sel of selectors) {
    const pts = samples
      .map((s) => ({ t: s.t, scrollY: s.y || 0, rect: s.r[sel] }))
      .filter((p) => p.rect)
      .map((p) => ({ t: p.t, top: p.rect.y + p.scrollY, h: p.rect.h }))
      .sort((a, b) => a.t - b.t);
    for (const dim of ['top', 'h']) {
      let best = null;
      for (let i = 1; i < pts.length; i++) {
        const dt = pts[i].t - pts[i - 1].t;
        if (dt > 260) continue;
        const delta = pts[i][dim] - pts[i - 1][dim];
        if (!best || Math.abs(delta) > Math.abs(best.delta)) {
          best = { selector: sel, dim, delta: Math.round(delta * 10) / 10,
            from: Math.round(pts[i - 1][dim] * 10) / 10, to: Math.round(pts[i][dim] * 10) / 10,
            t: Math.round((pts[i - 1].t + pts[i].t) / 2 * 10) / 10, dt: Math.round(dt) };
        }
      }
      if (best && Math.abs(best.delta) >= 2) out.push(best);
    }
  }
  return out.sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta));
}

function summarizeResources(probe) {
  const resources = probe.resources || [];
  const byKind = { bundle: [], entry: [], chunk: [], css: [], other: [] };
  for (const r of resources) {
    const base = r.name.split('/').pop().split('?')[0];
    if (base === 'app.js') byKind.bundle.push(r);
    else if (base === 'main.js' || base === 'ui.js') byKind.entry.push(r);
    else if (base === 'parts-diagram.js') byKind.chunk.push(r);
    else if (base === 'styles.css') byKind.css.push(r);
    else if (r.initiatorType === 'script' || base.endsWith('.js')) byKind.other.push(r);
    else byKind.other.push(r);
  }
  const sum = (arr, key) => arr.reduce((a, r) => a + (r[key] || 0), 0);
  const jsAll = [...byKind.bundle, ...byKind.entry, ...byKind.chunk, ...byKind.other.filter((r) => r.initiatorType === 'script')];
  const initialJs = [...byKind.bundle, ...byKind.entry];
  return {
    byKind,
    initialJsTransfer: sum(initialJs, 'transferSize'),
    initialJsEncoded: sum(initialJs, 'encodedBodySize'),
    deferredChunkTransfer: sum(byKind.chunk, 'transferSize'),
    deferredChunkEncoded: sum(byKind.chunk, 'encodedBodySize'),
    totalJsTransfer: sum(jsAll, 'transferSize'),
    chunkArrivalT: byKind.chunk[0] ? Math.round(byKind.chunk[0].responseEnd) : null,
    chunkStartT: byKind.chunk[0] ? Math.round(byKind.chunk[0].startTime) : null,
    cssTransfer: sum(byKind.css, 'transferSize'),
  };
}

function normalizeShifts(events, userStartT) {
  const shifts = events
    .filter((e) => e.type === 'layout-shift')
    .map((e) => {
      const t = e.entryT ?? e.t;
      const maxDy = (e.sources || []).reduce((m, s) => {
        if (s.previousRect && s.currentRect) {
          return Math.max(m, Math.abs(s.currentRect.y - s.previousRect.y));
        }
        return m;
      }, 0);
      const region = (e.sources || []).map((s) => s.node && s.node.region).find(Boolean) || null;
      const primaryNode = (e.sources || []).map((s) => s.node).find((n) => n && (n.id || n.cls || n.tag));
      return {
        t: Math.round(t * 100) / 100,
        phase: userStartT != null && t >= userStartT ? 'user' : 'initial',
        value: e.value,
        hadRecentInput: !!e.hadRecentInput,
        region,
        maxDy: Math.round(maxDy * 10) / 10,
        node: primaryNode || null,
        sources: e.sources || [],
      };
    })
    .sort((a, b) => a.t - b.t);
  return shifts;
}

function shotByTrigger(shots, trigger) {
  return shots.find((s) => s.trigger === trigger) || null;
}

export async function analyzeRun(runDir) {
  const runId = path.basename(runDir);
  const compareDir = path.join(runDir, 'compare');
  const actionDiffDir = path.join(compareDir, 'actions');
  await mkdir(compareDir, { recursive: true });
  await mkdir(actionDiffDir, { recursive: true });

  const analysis = {
    runId,
    analyzedAt: new Date().toISOString(),
    runDir: path.relative(ROOT, runDir),
    variants: [],
    viewports: [],
    runs: {},
    cross: [],
    checks: [],
  };

  const variantDirs = (await readdir(runDir, { withFileTypes: true })).filter((d) => d.isDirectory() && d.name !== 'compare');
  for (const vd of variantDirs) {
    const variant = vd.name;
    analysis.variants.push(variant);
    analysis.runs[variant] = {};
    const vpDirs = (await readdir(path.join(runDir, variant), { withFileTypes: true })).filter((d) => d.isDirectory());
    for (const vpd of vpDirs) {
      const vpKey = vpd.name;
      const dir = path.join(runDir, variant, vpKey);
      const manifest = await readJson(path.join(dir, 'manifest.json'));
      const probe = await readJson(path.join(dir, 'probe.json'));
      if (!analysis.viewports.find((v) => v.key === vpKey)) {
        analysis.viewports.push({ key: vpKey, width: manifest.viewport.w || manifest.shots[0]?.viewport?.w, height: manifest.viewport.h || manifest.shots[0]?.viewport?.h });
      }

      const userPhase = manifest.phases.find((p) => p.phase === 'user');
      const userStartT = userPhase ? userPhase.t : null;
      const shifts = normalizeShifts(manifest.events, userStartT);
      const initialShifts = shifts.filter((s) => s.phase === 'initial');
      const userShifts = shifts.filter((s) => s.phase === 'user');
      const jumps = geometryJumps(probe.samples || []);
      // 只取首屏阶段（用户操作开始前）的跳变作为“拆包闪动”判据；
      // 用户展开造成的文档位移单独保留在 procJumpUser 中。
      const initialJumps = jumps.filter((j) => userStartT == null || j.t < userStartT);
      const userJumps = jumps.filter((j) => userStartT != null && j.t >= userStartT);
      const procJump = initialJumps.find((j) => j.selector === '#procedure-section' && j.dim === 'top') || null;
      const procJumpUser = userJumps.find((j) => j.selector === '#procedure-section' && j.dim === 'top') || null;
      const slotHJump = initialJumps.find((j) => j.selector === '#parts-slot' && j.dim === 'h') || null;

      // 给每张截图附加最近采样的区域框
      const shots = manifest.shots.map((s) => {
        const ns = nearestSample(probe.samples || [], s.tPage);
        return { ...s, boxes: ns ? ns.sample.r : {}, sampleDeltaT: ns ? ns.deltaT : null };
      });

      const shotPath = (s) => path.join(dir, 'shots', s.file);
      const imgRel = (s) => `${variant}/${vpKey}/shots/${s.file}`;

      // 异常前后配对：挂载标记前后最近的 tick 截图
      let anomaly = null;
      const mountT = manifest.mountT != null ? Math.round(manifest.mountT) : null;
      if (mountT != null) {
        const before = shots.filter((s) => s.tPage < mountT - 20).sort((a, b) => b.tPage - a.tPage)[0] || null;
        const after = shots.filter((s) => s.tPage >= mountT - 20).sort((a, b) => a.tPage - b.tPage)[0] || null;
        if (before && after && before.seq !== after.seq) {
          const name = `${vpKey}__${variant}__anomaly`;
          const diff = await diffImages(shotPath(before), shotPath(after), path.join(compareDir, `${name}-diff.png`));
          anomaly = {
            mountT,
            pre: { ...before, img: imgRel(before) },
            post: { ...after, img: imgRel(after) },
            diff: { ...diff, diffImg: `compare/${name}-diff.png` },
          };
        }
      }

      // 用户操作相邻截图配对 + diff
      const actionChain = ['user-before', 'expand-step2', 'expand-step4', 'part-detail-3', 'expand-all', 'user-final'];
      const actions = [];
      for (let i = 1; i < actionChain.length; i++) {
        const a = shotByTrigger(shots, actionChain[i - 1]);
        const b = shotByTrigger(shots, actionChain[i]);
        if (!a || !b) continue;
        const name = `${variant}__${vpKey}__${actionChain[i - 1]}__${actionChain[i]}`;
        const diff = await diffImages(shotPath(a), shotPath(b), path.join(actionDiffDir, `${name}-diff.png`));
        actions.push({
          id: `${actionChain[i - 1]}->${actionChain[i]}`,
          label: actionChain[i].replace('user-', '').replaceAll('-', ' '),
          from: { trigger: a.trigger, tPage: a.tPage, img: imgRel(a), scrollY: a.scrollY },
          to: { trigger: b.trigger, tPage: b.tPage, img: imgRel(b), scrollY: b.scrollY },
          diff: { ...diff, diffImg: `compare/actions/${name}-diff.png` },
        });
      }

      const resources = summarizeResources(probe);
      const fcp = (probe.paints || []).find((p) => p.name === 'first-contentful-paint')?.startTime ?? null;

      // 区分两类首屏位移：
      //  - 发生在 FCP 附近/之前的，是首帧实现阶段的布局记账（最早截图已是终态，用户不可见）；
      //  - FCP 100ms 之后、用户操作之前发生的，才是真实“进来就看到闪一下”的中途位移。
      for (const s of shifts) {
        s.visible = s.phase === 'user' ? true : (fcp == null ? true : s.t - fcp > 100);
      }
      const flashInitialShifts = initialShifts.filter((s) => s.visible);
      const clsFlashInitial = Math.round(flashInitialShifts.reduce((a, s) => a + s.value, 0) * 1000) / 1000;

      const netFailures = (manifest.nodeNet || []).filter((n) => n.phase === 'failed' && !/favicon\.ico/.test(n.url || ''));
      const badStatus = (manifest.nodeNet || []).filter((n) => n.phase === 'response' && n.status >= 400 && !/favicon\.ico/.test(n.url || ''));

      analysis.runs[variant][vpKey] = {
        variant,
        viewport: vpKey,
        viewportLabel: manifest.viewport ? `${manifest.viewport.w}×${manifest.viewport.h}` : vpKey,
        url: manifest.baseUrl,
        chromeVersion: manifest.chromeVersion,
        mountT,
        userStartT,
        fcp: fcp ? Math.round(fcp * 100) / 100 : null,
        dcl: probe.navigation?.domContentLoadedEventEnd ?? null,
        loadEnd: probe.navigation?.loadEventEnd ?? null,
        clsInitial: Math.round(initialShifts.reduce((a, s) => a + s.value, 0) * 1000) / 1000,
        clsFlashInitial,
        flashShiftCount: flashInitialShifts.length,
        clsUser: Math.round(userShifts.reduce((a, s) => a + s.value, 0) * 1000) / 1000,
        initialShiftCount: initialShifts.length,
        userShiftCount: userShifts.length,
        initialShifts,
        userShifts,
        shifts,
        jumps,
        procJump,
        procJumpUser,
        slotHJump,
        // 连续几何曲线（100ms 采样），供报告时间线绘制位移/槽高变化；
        // proc.y 为文档相对 top（视口 rect.y + scrollY），不受用户滚动影响。
        geoSeries: {
          proc: (probe.samples || [])
            .map((s) => ({
              t: s.t,
              y: s.r['#procedure-section'] ? Math.round((s.r['#procedure-section'].y + (s.y || 0)) * 10) / 10 : null,
            }))
            .filter((p) => p.y != null),
          slot: (probe.samples || [])
            .map((s) => ({ t: s.t, h: s.r['#parts-slot'] ? s.r['#parts-slot'].h : 0 })),
        },
        resources,
        shots,
        anomaly,
        actions,
        consoleErrors: manifest.consoleErrors || [],
        pageErrors: manifest.pageErrors || [],
        netFailures,
        badStatus,
        eventCount: manifest.events.length,
      };
    }
  }

  // 跨构建终态像素比对（settled = 初始终态；user-final = 同一套用户操作后的终态）
  for (const vp of analysis.viewports) {
    for (const trigger of ['settled', 'user-final']) {
      for (const [aV, bV] of [['baseline', 'split-bad'], ['baseline', 'split-fixed']]) {
        const aRun = analysis.runs[aV]?.[vp.key];
        const bRun = analysis.runs[bV]?.[vp.key];
        const aShot = aRun && shotByTrigger(aRun.shots, trigger);
        const bShot = bRun && shotByTrigger(bRun.shots, trigger);
        if (!aShot || !bShot) continue;
        const name = `${vp.key}__${trigger}__${aV}-vs-${bV}`;
        const diff = await diffImages(
          path.join(runDir, aV, vp.key, 'shots', aShot.file),
          path.join(runDir, bV, vp.key, 'shots', bShot.file),
          path.join(compareDir, `${name}-diff.png`)
        );
        analysis.cross.push({
          viewport: vp.key,
          trigger,
          a: aV, b: bV,
          aImg: `${aV}/${vp.key}/shots/${aShot.file}`,
          bImg: `${bV}/${vp.key}/shots/${bShot.file}`,
          diffImg: `compare/${name}-diff.png`,
          diff,
        });
      }
    }
  }

  // ---------------- 判定 checks ----------------
  const get = (v, vp) => analysis.runs[v]?.[vp];
  const checks = [];
  const addCheck = (id, label, pass, detail) => checks.push({ id, label, pass: !!pass, detail });

  for (const vp of analysis.viewports) {
    const bad = get('split-bad', vp.key);
    const fixed = get('split-fixed', vp.key);
    const base = get('baseline', vp.key);
    if (bad) {
      const dy = bad.procJump ? Math.abs(bad.procJump.delta) : 0;
      addCheck(
        `repro-${vp.key}`,
        `[${vp.key}] split-bad 必须复现中途布局跳动`,
        dy >= 80 || bad.clsFlashInitial >= 0.05,
        `流程区文档位置最大跳变 ${dy}px；FCP 后可见 CLS=${bad.clsFlashInitial}（${bad.flashShiftCount} 次）；挂载 t=${bad.mountT}ms`
      );
    }
    for (const [v, run] of [['baseline', base], ['split-fixed', fixed]]) {
      if (!run) continue;
      const dy = run.procJump ? Math.abs(run.procJump.delta) : 0;
      addCheck(
        `stable-${v}-${vp.key}`,
        `[${vp.key}] ${v} 首屏无可见布局位移`,
        dy <= 4 && run.clsFlashInitial <= 0.02,
        `流程区文档位置跳变 ${dy}px；FCP 后可见 CLS=${run.clsFlashInitial}（首帧前记账 CLS=${run.clsInitial - run.clsFlashInitial}，阈值 4px / 0.02）`
      );
    }
  }

  for (const c of analysis.cross.filter((c) => c.trigger === 'settled')) {
    addCheck(
      `parity-${c.viewport}-${c.b}`,
        `[${c.viewport}] 终态截图一致：baseline vs ${c.b}`,
      c.diff.comparable && c.diff.ratio <= 0.002,
      `像素差异 ${c.diff.mismatchPixels}/${c.diff.width * c.diff.height} = ${(c.diff.ratio * 100).toFixed(4)}%`
    );
  }

  const fixedDesktop = get('split-fixed', 'desktop');
  const baseDesktop = get('baseline', 'desktop');
  if (fixedDesktop && baseDesktop) {
    const gain = baseDesktop.resources.initialJsTransfer - fixedDesktop.resources.initialJsTransfer;
    addCheck(
      'resource-gain',
      'split-fixed 保留拆包的首屏 JS 体积收益',
      fixedDesktop.resources.deferredChunkTransfer > 1000 &&
        fixedDesktop.resources.initialJsTransfer < baseDesktop.resources.initialJsTransfer * 0.7,
      `首屏入口 JS：baseline ${baseDesktop.resources.initialJsTransfer}B vs fixed ${fixedDesktop.resources.initialJsTransfer}B；延后 chunk ${fixedDesktop.resources.deferredChunkTransfer}B（t=${fixedDesktop.resources.chunkArrivalT}ms 到达）；减少 ${gain}B`
    );
  }

  const allRuns = Object.values(analysis.runs).flatMap((byVp) => Object.values(byVp));
  const errorRuns = allRuns.filter((r) => r.pageErrors.length || r.netFailures.length || r.badStatus.length);
  addCheck(
    'no-runtime-errors',
    '全部组合无页面异常 / 失败请求 / 4xx-5xx',
    errorRuns.length === 0,
    errorRuns.length
      ? errorRuns.map((r) => `${r.variant}/${r.viewport}: ${[...r.pageErrors, ...r.netFailures, ...r.badStatus].map((e) => e.message || e.error || e.status).join('; ')}`).join(' | ')
      : '6 个场景全部正常'
  );

  analysis.checks = checks;
  analysis.pass = checks.length > 0 && checks.every((c) => c.pass);

  await writeFile(path.join(runDir, 'analysis.json'), JSON.stringify(analysis, null, 2));
  return analysis;
}

async function latestRunDir() {
  const entries = (await readdir(RUNS_ROOT, { withFileTypes: true })).filter((d) => d.isDirectory());
  let best = null;
  for (const e of entries) {
    const p = path.join(RUNS_ROOT, e.name);
    try {
      const st = await stat(path.join(p, 'analysis.json'));
      if (!best || st.mtimeMs > best.mtime) best = { p, mtime: st.mtimeMs };
    } catch { /* no analysis yet */ }
  }
  if (!best) throw new Error(`未找到 ${RUNS_ROOT} 下的 analysis.json，请先运行 capture / replay`);
  return best.p;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  const i = args.indexOf('--run');
  const runDir = i >= 0 ? path.resolve(args[i + 1]) : await latestRunDir();
  console.log(`[analyze] 分析 ${runDir}`);
  const a = await analyzeRun(runDir);
  for (const c of a.checks) console.log(`  ${c.pass ? 'PASS' : 'FAIL'}  ${c.label} — ${c.detail}`);
  console.log(`[analyze] 总体：${a.pass ? 'PASS' : 'FAIL'}（${a.checks.filter((c) => c.pass).length}/${a.checks.length}）`);
  if (!a.pass) process.exitCode = 1;
}
