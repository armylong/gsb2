// 用本机 Chrome 对甲、乙两版跑同一份网格、同一串操作，输出：
//  - 首屏实际发出的脚本（以服务端访问日志为准，含 Worker 脚本）
//  - 打开等深线后才发出的脚本
//  - 拖动期间 / 拖动结束到恢复空闲 / 全程的最长主线程停顿（longtask）
//
// 操作序列（两版完全一致）：打开等深线 → 等首帧 → 时间片 0→47 拖 33 步
// （页内 setInterval 每 60ms 一步，主线程堵了输入就排队，和真人拖动一样）
// → 立刻点“返回预览” → 再拖 5 步 → 等全部算完。
import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import puppeteer from 'puppeteer-core';
import { createStaticServer, repoRoot } from './server.mjs';

const CHROME = process.env.CHROME_PATH
  ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const DRAG_A_STEPS = Array.from({ length: 33 }, (_, i) => Math.round((i * 47) / 32));
const DRAG_B_STEPS = [47, 40, 33, 26, 20];

// 在页面里按固定节奏拖动时间滑块；每处理一步记一个时间戳（主线程堵了会延后记录）
function dragInPage(page, steps, interval, logName) {
  return page.evaluate((steps, interval, logName) => {
    window[logName] = [];
    let i = 0;
    const s = document.querySelector('#time');
    const timer = setInterval(() => {
      s.value = String(steps[i]);
      s.dispatchEvent(new Event('input', { bubbles: true }));
      window[logName].push(performance.now());
      if (++i >= steps.length) clearInterval(timer);
    }, interval);
  }, steps, interval, logName);
}

async function runVersion(browser, hits, port, ver) {
  const page = await browser.newPage();
  await page.evaluateOnNewDocument(() => {
    window.__lt = [];
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) window.__lt.push({ start: e.startTime, dur: e.duration });
    }).observe({ entryTypes: ['longtask'] });
  });

  const jsCount = () => hits.filter((h) => h.path.endsWith('.js')).length;
  const jsStart = jsCount(); // hits 是两版共用的累计日志，先记下本版的起点
  await page.goto(`http://127.0.0.1:${port}/src/${ver}/`, { waitUntil: 'load' });
  await sleep(600);
  const firstScreenJs = jsCount(); // 首屏（load + 0.6s 内）实发的脚本数

  await page.click('#openContour');
  await page.waitForFunction('window.__drawn === true', { timeout: 60000, polling: 100 });

  await dragInPage(page, DRAG_A_STEPS, 60, '__logA');
  await page.waitForFunction(`window.__logA && window.__logA.length === ${DRAG_A_STEPS.length}`,
    { timeout: 120000, polling: 100 });

  await page.click('#back');
  await dragInPage(page, DRAG_B_STEPS, 100, '__logB');
  await page.waitForFunction(`window.__logB && window.__logB.length === ${DRAG_B_STEPS.length}`,
    { timeout: 120000, polling: 100 });

  await page.waitForFunction('window.__idle === true', { timeout: 180000, polling: 200 });
  const m = await page.evaluate(() => ({
    lt: window.__lt,
    a: window.__logA,
    b: window.__logB,
    idleAt: window.__idleAt,
  }));

  const jsHits = hits.filter((h) => h.path.endsWith('.js')).map((h) => h.path);
  const dedup = (list) => [...new Set(list)];
  const withSize = async (paths) => Promise.all(paths.map(async (p) => ({
    path: p,
    bytes: (await stat(join(repoRoot, p))).size,
  })));
  const firstScreen = await withSize(dedup(jsHits.slice(jsStart, firstScreenJs)));
  const deferred = await withSize(dedup(jsHits.slice(firstScreenJs)));

  const inWindow = ([s, e]) => m.lt.filter((x) => x.start < e && x.start + x.dur > s);
  const maxDur = (arr) => (arr.length ? Math.max(...arr.map((x) => x.dur)) : 0);
  // 窗口 A：拖动期间；窗口 B：拖动结束（含退出、再拖 5 步）直到恢复空闲
  const winA = [m.a[0], m.a[m.a.length - 1]];
  const winB = [m.a[m.a.length - 1], m.idleAt];
  await page.close();
  return {
    firstScreen,
    deferred,
    dragA: { n: inWindow(winA).length, max: maxDur(inWindow(winA)) },
    dragB: { n: inWindow(winB).length, max: maxDur(inWindow(winB)) },
    all: { n: m.lt.length, max: maxDur(m.lt) },
    tailMs: m.idleAt - m.a[m.a.length - 1], // 拖完最后一步到真正空闲的时长
  };
}

function fmtScripts(list) {
  return list.map((s) => `    ${s.path}  ${(s.bytes / 1024).toFixed(1)} KB`).join('\n');
}

const { server, port, hits } = await createStaticServer(repoRoot);
const browser = await puppeteer.launch({ executablePath: CHROME, headless: true });

const out = {};
for (const ver of ['v1', 'v2']) {
  out[ver] = await runVersion(browser, hits, port, ver);
}

await browser.close();
server.close();

const name = { v1: '甲版（首屏全量）', v2: '乙版（按需加载）' };
for (const ver of ['v1', 'v2']) {
  const r = out[ver];
  const totalKB = r.firstScreen.reduce((s, x) => s + x.bytes, 0) / 1024;
  console.log(`\n== ${name[ver]} ==`);
  console.log(`首屏实发脚本 ${r.firstScreen.length} 个，共 ${totalKB.toFixed(1)} KB：`);
  console.log(fmtScripts(r.firstScreen));
  if (r.deferred.length) {
    console.log(`打开等深线后才发出 ${r.deferred.length} 个：`);
    console.log(fmtScripts(r.deferred));
  }
  console.log(`主线程停顿（>50ms 的 longtask）：`);
  console.log(`  拖动期间：${r.dragA.n} 次，最长 ${r.dragA.max.toFixed(0)} ms`);
  console.log(`  拖完到恢复空闲（含退出后再拖）：${r.dragB.n} 次，最长 ${r.dragB.max.toFixed(0)} ms，历时 ${r.tailMs.toFixed(0)} ms`);
  console.log(`  全程：${r.all.n} 次，最长 ${r.all.max.toFixed(0)} ms`);
}

console.log(`\n== 对比 ==`);
console.log(`首屏脚本：甲 ${out.v1.firstScreen.length} 个 / 乙 ${out.v2.firstScreen.length} 个`);
console.log(`拖动期间最长主线程停顿：甲 ${out.v1.dragA.max.toFixed(0)} ms / 乙 ${out.v2.dragA.max.toFixed(0)} ms`);
console.log(`拖完到恢复空闲最长停顿：甲 ${out.v1.dragB.max.toFixed(0)} ms / 乙 ${out.v2.dragB.max.toFixed(0)} ms`);
