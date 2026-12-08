/**
 * 真实 Chrome 对照脚本：用同一份文稿跑缺陷版 / 修复版 × 两种资源到达顺序，
 * 采集资源顺序、初始化事件、可见印章与样稿一致性，输出报告与截图。
 *
 * 用法：
 *   npm install
 *   npm run compare              # 自动起 vite preview（先 npm run build）或 dev
 *
 * 实现仅依赖 playwright-core（不下载浏览器），executablePath 指向本机 Chrome。
 */
import { chromium } from 'playwright-core';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

type Version = 'buggy' | 'fixed';
type Order = 'engine-first' | 'assets-first';

interface Scenario {
  name: string;
  version: Version;
  order: Order;
  engineDelay: number;
  assetsDelay: number;
  lifecycle?: boolean;
}

const CHROME_CANDIDATES = [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/usr/bin/google-chrome',
];

const PORT = 5217;
const BASE = `http://localhost:${PORT}`;
const OUT_DIR = join(process.cwd(), 'test-results');
const TIMEOUT_MS = 45000;

const SCENARIOS: Scenario[] = [
  { name: '01-buggy-engine-first', version: 'buggy', order: 'engine-first', engineDelay: 300, assetsDelay: 2200 },
  { name: '02-buggy-assets-first', version: 'buggy', order: 'assets-first', engineDelay: 2200, assetsDelay: 300 },
  { name: '03-fixed-engine-first', version: 'fixed', order: 'engine-first', engineDelay: 300, assetsDelay: 2200 },
  { name: '04-fixed-assets-first', version: 'fixed', order: 'assets-first', engineDelay: 2200, assetsDelay: 300 },
  { name: '05-fixed-lifecycle', version: 'fixed', order: 'engine-first', engineDelay: 300, assetsDelay: 2200, lifecycle: true },
];

function findChrome(): string {
  const hit = CHROME_CANDIDATES.find((p) => existsSync(p));
  if (!hit) {
    throw new Error('未找到本机 Chrome，请在 CHROME_CANDIDATES 中补充路径，或安装 Google Chrome');
  }
  return hit;
}

function waitForPort(url: string, timeoutMs: number): Promise<void> {
  const start = Date.now();
  return new Promise((resolve, reject) => {
    const tick = async () => {
      try {
        const res = await fetch(url);
        if (res.ok) return resolve();
      } catch {
        /* 尚未起来 */
      }
      if (Date.now() - start > timeoutMs) return reject(new Error(`服务器在 ${timeoutMs}ms 内未就绪：${url}`));
      setTimeout(tick, 400);
    };
    tick();
  });
}

async function startServer(): Promise<{ stop: () => void }> {
  const hasBuild = existsSync(join(process.cwd(), 'dist', 'index.html'));
  const command = 'npx';
  const args = hasBuild ? ['vite', 'preview', '--port', String(PORT), '--strictPort'] : ['vite', '--port', String(PORT), '--strictPort'];
  console.log(hasBuild ? '▶ 使用 vite preview（dist 已构建）' : '▶ 未发现 dist，回退到 vite dev');

  const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout.on('data', (d) => process.stdout.write(`[vite] ${d}`));
  child.stderr.on('data', (d) => process.stderr.write(`[vite] ${d}`));

  await waitForPort(BASE, 20000);
  return {
    stop: () => {
      child.kill('SIGTERM');
    },
  };
}

interface Snapshot {
  version: string;
  state: string;
  instanceCount: number;
  activeSeal: string;
  fontPx: number;
  panelCollapsed: boolean;
  stamps: Array<{ reqId: string; sealId: string; status: string; xPct: number; yPct: number }>;
  timeline: Array<{ seq: number; t: number; level: string; message: string; reqId?: string }>;
  resourceEntries: Array<{ name: string; duration: number }>;
}

async function runScenario(browser: import('playwright-core').Browser, sc: Scenario): Promise<{
  snapshot: Snapshot;
  visibleSeals: number;
  droppedMarkers: number;
  draft: unknown | null;
  assertions: Array<{ name: string; pass: boolean; detail: string }>;
}> {
  const context = await browser.newContext({ viewport: { width: 1440, height: 960 } });
  const page = await context.newPage();
  const consoleLogs: string[] = [];
  page.on('console', (msg) => consoleLogs.push(`[${msg.type()}] ${msg.text()}`));

  const query = new URLSearchParams({
    version: sc.version,
    engineDelay: String(sc.engineDelay),
    assetsDelay: String(sc.assetsDelay),
    auto: '1',
  });
  if (sc.lifecycle) query.set('scenario', 'lifecycle');

  await page.goto(`${BASE}/?${query.toString()}`, { waitUntil: 'domcontentloaded' });

  // 等待自动化序列完成（回调在浏览器页面内执行，用局部断言访问页面注入的钩子）
  await page.waitForFunction(() => (window as unknown as { sealDemo?: { autoDone: boolean } }).sealDemo?.autoDone === true, {
    timeout: TIMEOUT_MS,
  });
  const snapshot = (await page.evaluate(() =>
    (window as unknown as { sealDemo: { snapshot: () => Snapshot } }).sealDemo.snapshot(),
  )) as Snapshot;

  const visibleSeals = await page.locator('.stamp-rendered').count();
  const droppedMarkers = await page.locator('.stamp-marker.dropped').count();

  let draft: unknown | null = null;
  if (sc.lifecycle) {
    const raw = await page.evaluate(() =>
      (window as unknown as { localStorage: Storage }).localStorage.getItem('seal-proof-draft-v1'),
    );
    draft = raw ? JSON.parse(raw) : null;
  }

  await page.screenshot({ path: join(OUT_DIR, `${sc.name}.png`), fullPage: true });
  await writeFile(join(OUT_DIR, `${sc.name}.timeline.txt`), consoleLogs.join('\n'));
  await context.close();

  /* ---------------- 断言 ---------------- */
  const assertions: Array<{ name: string; pass: boolean; detail: string }> = [];
  const check = (name: string, pass: boolean, detail: string) => assertions.push({ name, pass, detail });

  const orderObserved = snapshot.resourceEntries
    .slice()
    .sort((a, b) => a.duration - b.duration)
    .map((r) => (r.name.includes('engine') ? 'seal-engine' : 'seal-assets'));
  check(
    `资源到达顺序为 ${sc.order}`,
    orderObserved[0] === (sc.order === 'engine-first' ? 'seal-engine' : 'seal-assets'),
    `按耗时排序：${orderObserved.join(' → ')}`,
  );

  const hasDownloadedButNotReady =
    snapshot.timeline.filter((e) => e.message.includes('资源下载完成：')).length >= 2;
  const readyEvent = snapshot.timeline.find((e) => e.message.includes('插件已就绪'));
  check(
    '两个资源均下载完成',
    hasDownloadedButNotReady,
    hasDownloadedButNotReady
      ? `完成事件 2 条（下载成功 ≠ 插件可用，可用性另见就绪断言）`
      : '缺少资源完成事件',
  );

  if (sc.version === 'buggy' && sc.order === 'engine-first') {
    check('缺陷版在顺序反转下卡死', snapshot.state === 'stalled', `终态=${snapshot.state}`);
    check('不存在就绪事件', readyEvent === undefined, readyEvent ? `意外出现：${readyEvent.message}` : '无就绪事件（符合预期）');
    check('两处盖章均被丢弃', snapshot.stamps.every((s) => s.status === 'dropped') && snapshot.stamps.length >= 2,
      `状态分布=${snapshot.stamps.map((s) => s.status).join(',')}`);
    check('页面无可见印章', visibleSeals === 0, `可见印章数=${visibleSeals}`);
  } else if (sc.version === 'buggy') {
    // 素材先到：插件最终能 ready（事件没被错过），但加载期间的操作仍因无就绪队列而丢弃。
    // 对照场景 01 可知：顺序正常只是"能启动"，并不等于"操作有保障"。
    check('缺陷版在素材先到时可正常就绪（对照：顺序反转时卡死）', snapshot.state === 'ready', `终态=${snapshot.state}`);
    check(
      '加载期间两处盖章仍被丢弃（缺陷版无就绪队列；修复版同场景为兑现）',
      snapshot.stamps.slice(0, 2).every((s) => s.status === 'dropped') && snapshot.stamps.length >= 2,
      `状态分布=${snapshot.stamps.map((s) => s.status).join(',')}`,
    );
    check(
      '终态 ready 后补盖一枚可以成功（证明问题在就绪队列，而非渲染能力）',
      snapshot.stamps.some((s) => s.status === 'fulfilled') && visibleSeals === 1,
      `最终状态分布=${snapshot.stamps.map((s) => s.status).join(',')}，可见印章=${visibleSeals}`,
    );
  } else {
    check('修复版终态为 ready（与到达顺序无关）', snapshot.state === 'ready', `终态=${snapshot.state}`);
    check('存在就绪事件', readyEvent !== undefined, readyEvent ? `@${readyEvent.t.toFixed(0)}ms` : '缺失');
    check('所有盖章均兑现（含加载期间排队的两处）', snapshot.stamps.every((s) => s.status === 'fulfilled') && snapshot.stamps.length >= 3,
      `状态分布=${snapshot.stamps.map((s) => s.status).join(',')}`);
    check('页面可见印章数与兑现数一致', visibleSeals === snapshot.stamps.length, `可见=${visibleSeals}`);
    check('无丢弃标记', droppedMarkers === 0, `丢弃标记=${droppedMarkers}`);
  }

  if (sc.lifecycle) {
    const d = draft as { stamps: Array<{ status: string; sealId: string }> } | null;
    check('样稿已保存', d !== null, d ? `共 ${d.stamps.length} 处` : 'localStorage 无样稿');
    check(
      '样稿与当前操作一致（全部兑现，含一枚财务章）',
      !!d && d.stamps.length >= 3 && d.stamps.every((s) => s.status === 'fulfilled') && d.stamps.some((s) => s.sealId === 'finance'),
      d ? JSON.stringify(d.stamps.map((s) => ({ sealId: s.sealId, status: s.status }))) : '无',
    );
    check('插件只启动一次（实例数不叠加）', snapshot.instanceCount === 1, `instanceCount=${snapshot.instanceCount}`);
    check('面板已重新展开', snapshot.panelCollapsed === false, `collapsed=${snapshot.panelCollapsed}`);
  }

  return { snapshot, visibleSeals, droppedMarkers, draft, assertions };
}

async function main(): Promise<void> {
  await mkdir(OUT_DIR, { recursive: true });
  const server = await startServer();
  const chromePath = findChrome();
  console.log(`▶ 使用浏览器：${chromePath}`);

  const browser = await chromium.launch({ executablePath: chromePath, headless: true });
  const lines: string[] = [];
  let failures = 0;

  try {
    for (const sc of SCENARIOS) {
      console.log(`\n── 场景 ${sc.name}（${sc.version} / ${sc.order}）──`);
      const result = await runScenario(browser, sc);
      await writeFile(join(OUT_DIR, `${sc.name}.snapshot.json`), JSON.stringify(result.snapshot, null, 2));

      for (const a of result.assertions) {
        const mark = a.pass ? 'PASS' : 'FAIL';
        if (!a.pass) failures += 1;
        const line = `[${mark}] ${sc.name} :: ${a.name} —— ${a.detail}`;
        console.log(line);
        lines.push(line);
      }
      const summary = `    终态=${result.snapshot.state} 资源=${result.snapshot.resourceEntries
        .map((r) => `${r.name.split('/').pop()}(${r.duration}ms)`)
        .join(', ')} 可见印章=${result.visibleSeals} 丢弃=${result.droppedMarkers} 实例数=${result.snapshot.instanceCount}`;
      console.log(summary);
      lines.push(summary);
    }
  } finally {
    await browser.close();
    server.stop();
  }

  const report = [`# 真实 Chrome 对照报告 ${new Date().toISOString()}`, '', ...lines, '', failures === 0 ? '全部断言通过 ✅' : `共 ${failures} 条断言失败 ❌`, ''].join('\n');
  await writeFile(join(OUT_DIR, 'report.md'), report);
  console.log(`\n报告与截图已写入 ${OUT_DIR}/`);
  if (failures > 0) process.exitCode = 1;
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
