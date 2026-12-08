#!/usr/bin/env node
/*
 * 入口: 在真实 Chrome 里跑两个版本
 *   node run-perf.js            # 性能场景 3 轮 + 功能断言
 *   node run-perf.js --quick    # 性能场景 1 轮
 * 产物: reports/{时间戳}/ 下的 data.json / report.md / traces / screenshots
 */
import { chromium } from "playwright-core";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { resolveChrome } from "./lib/chrome.js";
import { startServer } from "./lib/server.js";
import { parseTrace } from "./lib/parse-trace.js";
import { analyze, JANK_MS, SEVERE_MS } from "./lib/analyze.js";
import { perfScenarios, functionalChecks, sleep } from "./lib/scenarios.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");
const quick = process.argv.includes("--quick");
const RUNS = quick ? 1 : 3;
const CPU_RATE = 4;

const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const outDir = path.join(__dirname, "reports", stamp);
const traceDir = path.join(outDir, "traces");
const shotDir = path.join(outDir, "screenshots");
fs.mkdirSync(traceDir, { recursive: true });
fs.mkdirSync(shotDir, { recursive: true });

const VERSIONS = [
  { id: "good", label: "优化版 (fixed + transform)", urlPath: "/version-good/index.html" },
  { id: "bad", label: "对照版 (absolute + 几何属性动画)", urlPath: "/version-bad/index.html" },
];

const TRACE_CATEGORIES = [
  "-*",
  "devtools.timeline",
  "disabled-by-default-devtools.timeline",
  "disabled-by-default-devtools.timeline.frame",
  "disabled-by-default-blink.debug.layout",
  "blink.user_timing",
  "loading",
];

async function startTracing(client, tracePath) {
  await client.send("Tracing.start", {
    categories: TRACE_CATEGORIES.join(","),
    options: "sampling-frequency=1000",
    transferMode: "ReturnAsStream",
  });
  const buffered = [];
  client.on("Tracing.dataCollected", (p) => {
    if (p.value) buffered.push(...p.value);
  });
  return new Promise((resolve, reject) => {
    client.on("Tracing.tracingComplete", async (p) => {
      try {
        if (p.stream) {
          // ReturnAsStream: 必须循环读到 eof, 单次 IO.read 只返回头 1MB
          const chunks = [];
          let handle = p.stream;
          for (;;) {
            const resp = await client.send("IO.read", { handle, size: 1024 * 1024 });
            if (resp.data) chunks.push(resp.data);
            if (resp.eof) {
              await client.send("IO.close", { handle }).catch(() => {});
              break;
            }
          }
          fs.writeFileSync(tracePath, chunks.join(""));
        } else {
          fs.writeFileSync(tracePath, JSON.stringify({ traceEvents: buffered }));
        }
        resolve();
      } catch (err) {
        reject(err);
      }
    });
  });
}

async function runPerfOnce(browser, baseUrl, version, scenario, runIdx) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  const client = await context.newCDPSession(page);
  await client.send("Emulation.setCPUThrottlingRate", { rate: CPU_RATE });

  const tracePath = path.join(traceDir, `${version.id}-${scenario.id}-run${runIdx}.json`);
  const traceDone = startTracing(client, tracePath);
  await page.goto(baseUrl + version.urlPath, { waitUntil: "networkidle" });
  await sleep(400);
  const t0 = Date.now();
  await scenario.run(page);
  await sleep(500);
  await client.send("Tracing.end");
  await traceDone;
  const wallMs = Date.now() - t0;

  const pageData = await page.evaluate(() => {
    const d = window.__lensDebug;
    return {
      version: d.version,
      events: d.events,
      frames: d.frames,
      layoutShifts: d.layoutShifts,
      longTasks: d.longTasks,
      highRequests: d.highRequests,
    };
  });
  await context.close();

  const traceJson = JSON.parse(fs.readFileSync(tracePath, "utf8"));
  const traceInfo = parseTrace(traceJson);
  const analysis = analyze(pageData, traceInfo);
  return { wallMs, analysis, counts: traceInfo.counts, tracePath, pageData };
}

function median(nums) {
  const s = nums.slice().sort((a, b) => a - b);
  return s.length ? s[Math.floor(s.length / 2)] : 0;
}

function aggregate(runs) {
  const a = runs[0].analysis;
  const s = a.summary;
  const pick = (fn) => median(runs.map((r) => fn(r)));
  const agg = {
    clsTotal: pick((r) => r.analysis.summary.clsTotal),
    layoutShiftCount: pick((r) => r.analysis.summary.layoutShiftCount),
    longTaskCount: pick((r) => r.analysis.summary.longTaskCount),
    longTaskMs: pick((r) => r.analysis.summary.longTaskMs),
    jank: pick((r) => r.analysis.summary.frames.jank),
    severe: pick((r) => r.analysis.summary.frames.severe),
    frames: pick((r) => r.analysis.summary.frames.frames),
    frameP95: pick((r) => r.analysis.summary.frames.p95),
    frameMax: pick((r) => r.analysis.summary.frames.max),
    layoutMs: pick((r) => r.analysis.summary.tracePhaseTotalsMs.layout),
    recalcMs: pick((r) => r.analysis.summary.tracePhaseTotalsMs["recalc-style"]),
    paintMs: pick((r) => r.analysis.summary.tracePhaseTotalsMs.paint),
    compositeMs: pick((r) => r.analysis.summary.tracePhaseTotalsMs.composite),
    renderMs: pick((r) => r.analysis.summary.traceRenderMs),
    rasterMs: pick((r) => r.analysis.summary.tracePhaseTotalsMs.raster),
    gpuMs: pick((r) => r.analysis.summary.tracePhaseTotalsMs.gpu),
    wallMs: pick((r) => r.wallMs),
    layoutCount: pick((r) => r.counts.layout || 0),
    paintCount: pick((r) => r.counts.paint || 0),
    rasterCount: pick((r) => r.counts.raster || 0),
    compositeCount: pick((r) => r.counts.composite || 0),
  };
  return { agg, events: a.rows, episodes: a.episodes, summary: s };
}

async function runFunctional(browser, baseUrl, version) {
  const results = [];
  for (const check of functionalChecks) {
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const page = await context.newPage();
    let sub;
    try {
      sub = await check.run(page, baseUrl + version.urlPath);
      await page.screenshot({
        path: path.join(shotDir, `${version.id}-${check.id}.png`),
        fullPage: false,
      });
    } catch (err) {
      sub = [{ name: check.name, pass: false, detail: `异常: ${err.message}` }];
      try {
        await page.screenshot({ path: path.join(shotDir, `${version.id}-${check.id}-error.png`) });
      } catch { /* 页面已关闭 */ }
    }
    results.push({ id: check.id, name: check.name, checks: sub });
    await context.close();
  }
  return results;
}

function fmt(n, d = 1) {
  return Number.isFinite(n) ? n.toFixed(d) : "-";
}

function buildMarkdown(perfData, funcData, env) {
  const lines = [];
  lines.push("# 自然标本放大镜 · 真实浏览器性能对比报告");
  lines.push("");
  lines.push(`- 生成时间: ${new Date().toISOString()}`);
  lines.push(`- 浏览器: ${env.chrome}`);
  lines.push(`- 视口: 1280×900 · CPU 节流: ${CPU_RATE}x · 每场景轮次: ${RUNS}(取中位数) · 掉帧阈值: 帧间隔 > ${fmt(JANK_MS, 1)}ms, 严重长帧 > ${fmt(SEVERE_MS, 1)}ms`);
  lines.push("");
  lines.push("## 1. 场景级汇总(中位数)");
  lines.push("");
  for (const sc of perfScenarios) {
    const g = perfData.good[sc.id].agg;
    const b = perfData.bad[sc.id].agg;
    lines.push(`### ${sc.name}（\`${sc.id}\`）`);
    lines.push("");
    lines.push("| 指标 | 优化版 | 对照版 | 对照/优化 |");
    lines.push("|---|---:|---:|---:|");
    const row = (label, key, d = 1, unit = "") => {
      const ratio = g[key] ? (b[key] / g[key]) : null;
      lines.push(`| ${label} | ${fmt(g[key], d)}${unit} | ${fmt(b[key], d)}${unit} | ${ratio === null ? "—" : fmt(ratio, 2) + "×"} |`);
    };
    row("渲染阶段总耗时 trace", "renderMs", 1, "ms");
    row("Layout 耗时", "layoutMs", 2, "ms");
    row("Layout 次数", "layoutCount", 0);
    row("RecalcStyle 耗时", "recalcMs", 2, "ms");
    row("Paint 耗时", "paintMs", 1, "ms");
    row("Paint 次数", "paintCount", 0);
    row("Composite 耗时(合成线程 Commit)", "compositeMs", 1, "ms");
    row("Composite 帧数", "compositeCount", 0);
    row("Raster 光栅耗时(工作线程)", "rasterMs", 1, "ms");
    row("Raster 次数", "rasterCount", 0);
    row("GPU 任务耗时", "gpuMs", 1, "ms");
    row("掉帧数(帧间隔 >55fps 预算)", "jank", 0);
    row("严重长帧数(<30fps)", "severe", 0);
    row("帧间隔 p95", "frameP95", 1, "ms");
    row("最大帧间隔", "frameMax", 1, "ms");
    row("LongTask 总耗时", "longTaskMs", 1, "ms");
    row("累计 CLS", "clsTotal", 4);
    row("LayoutShift 条数", "layoutShiftCount", 0);
    row("场景墙钟耗时", "wallMs", 0, "ms");
    lines.push("");
  }

  lines.push("## 2. 交互级归因(最后一轮, 可逐事件查到触发源)");
  lines.push("");
  for (const v of VERSIONS) {
    lines.push(`### ${v.label}`);
    lines.push("");
    for (const sc of perfScenarios) {
      const events = perfData[v.id][sc.id].events;
      lines.push(`<details><summary>${sc.name} — ${events.length} 个埋点事件</summary>`);
      lines.push("");
      lines.push("| # | 事件 | 区域 | Layout ms | Paint ms | Composite ms | 掉帧 | 严重 | CLS | LongTask ms |");
      lines.push("|---:|---|---|---:|---:|---:|---:|---:|---:|---:|");
      for (const e of events) {
        lines.push(
          `| ${e.id} | ${e.type} | ${e.region || "—"} | ${fmt(e.tracePhasesMs.layout, 2)} | ${fmt(e.tracePhasesMs.paint, 2)} | ${fmt(e.tracePhasesMs.composite, 2)} | ${e.frames.jank} | ${e.frames.severe} | ${fmt(e.cls, 4)} | ${fmt(e.longTaskMs, 1)} |`
        );
      }
      lines.push("");
      lines.push("</details>");
      lines.push("");
    }
  }

  lines.push("## 3. 开关回合(episode)汇总");
  lines.push("");
  for (const v of VERSIONS) {
    lines.push(`### ${v.label}`);
    lines.push("");
    lines.push("| 场景 | 区域/模式 | 时长 ms | 事件数 | 掉帧 | 严重 | CLS | Layout ms | Paint ms | Raster ms | Composite ms |");
    lines.push("|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|");
    for (const sc of perfScenarios) {
      for (const ep of perfData[v.id][sc.id].episodes) {
        lines.push(
          `| ${sc.id} | ${ep.region}/${ep.mode} | ${fmt(ep.durationMs, 0)} | ${ep.events} | ${ep.frames.jank} | ${ep.frames.severe} | ${fmt(ep.cls, 4)} | ${fmt(ep.layoutMs, 2)} | ${fmt(ep.paintMs, 2)} | ${fmt(ep.rasterMs, 2)} | ${fmt(ep.compositeMs, 2)} |`
        );
      }
    }
    lines.push("");
  }

  lines.push("## 4. 功能断言");
  lines.push("");
  for (const v of VERSIONS) {
    lines.push(`### ${v.label}`);
    lines.push("");
    lines.push("| 检查项 | 子断言 | 结果 | 详情 |");
    lines.push("|---|---|---|---|");
    for (const group of funcData[v.id]) {
      for (const c of group.checks) {
        lines.push(`| ${group.name} | ${c.name} | ${c.pass ? "✅" : "❌"} | ${String(c.detail).replace(/\|/g, "\\|")} |`);
      }
    }
    lines.push("");
  }

  lines.push("## 5. 高清资源懒加载证据");
  lines.push("");
  for (const v of VERSIONS) {
    const reqs = new Set();
    for (const sc of perfScenarios) {
      for (const r of perfData[v.id][sc.id].summary.highRequests) reqs.add(r);
    }
    lines.push(`- ${v.label}: 性能场景中出现的高清请求 = ${[...reqs].join(", ") || "(无)"}; 初始页面仅加载 \`*-low.svg\`(见功能断言 lazy-load)。`);
  }
  lines.push("");
  lines.push("## 6. 截图与原始 trace");
  lines.push("");
  lines.push(`- 截图: \`screenshots/<version>-<check>.png\``);
  lines.push(`- Chrome trace: \`traces/<version>-<scenario>-runN.json\`, 可用 chrome://tracing 或 https://ui.perfetto.dev 打开, 搜索 \`lens:\` 标记即可定位每次交互。`);
  lines.push("");
  return lines.join("\n");
}

async function main() {
  const chromePath = resolveChrome();
  const server = await startServer(REPO_ROOT);
  console.log(`static server: ${server.base}`);

  // 浏览器崩溃自愈: 重 SVG + 长 trace 下 headless Chrome 可能被系统回收,
  // 检测到 disconnected 就重启, 单条用例失败自动重试一次
  let browser = null;
  const launch = () =>
    chromium.launch({
      executablePath: chromePath,
      headless: true,
      args: [
        "--force-color-profile=srgb",
        "--disable-background-timer-throttling",
        "--disable-dev-shm-usage",
        "--js-flags=--max-old-space-size=2048",
      ],
    });
  browser = await launch();
  async function ensureBrowser() {
    if (!browser.isConnected()) {
      console.log("\n  ! 浏览器已断开, 重启中 ...");
      browser = await launch();
    }
    return browser;
  }
  async function withRetry(label, fn) {
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        await ensureBrowser();
        return await fn(browser);
      } catch (err) {
        console.log(`\n  ! ${label} 第 ${attempt} 次失败: ${err.message.split("\n")[0]}`);
        if (attempt === 2) throw err;
        await new Promise((r) => setTimeout(r, 800));
      }
    }
  }

  const perfData = {};
  for (const v of VERSIONS) perfData[v.id] = {};
  for (const v of VERSIONS) {
    for (const sc of perfScenarios) {
      process.stdout.write(`[perf] ${v.id} / ${sc.id} x${RUNS} ... `);
      const runs = [];
      for (let i = 1; i <= RUNS; i++) {
        runs.push(await withRetry(`${v.id}/${sc.id}#${i}`, (b) => runPerfOnce(b, server.base, v, sc, i)));
      }
      perfData[v.id][sc.id] = aggregate(runs);
      // 仅保留中位数轮次之外的原始数据于 data.json, trace 文件全留
      perfData[v.id][sc.id].rawRuns = runs.map((r) => ({
        wallMs: r.wallMs,
        counts: r.counts,
        summary: r.analysis.summary,
        highRequests: r.pageData.highRequests,
      }));
      const a = perfData[v.id][sc.id].agg;
      console.log(`render=${fmt(a.renderMs)}ms layout=${fmt(a.layoutMs, 2)}ms jank=${a.jank} cls=${fmt(a.clsTotal, 4)}`);
    }
  }

  const funcData = {};
  for (const v of VERSIONS) {
    process.stdout.write(`[functional] ${v.id} ... `);
    funcData[v.id] = await withRetry(`functional/${v.id}`, (b) => runFunctional(b, server.base, v));
    const failed = funcData[v.id].flatMap((g) => g.checks).filter((c) => !c.pass).length;
    console.log(failed === 0 ? "全部通过" : `${failed} 项失败`);
  }

  await browser.close().catch(() => {});
  await server.stop();

  const env = { chrome: chromePath, cpuRate: CPU_RATE, runs: RUNS };
  fs.writeFileSync(path.join(outDir, "data.json"), JSON.stringify({ env, perfData, funcData }, null, 2));
  const md = buildMarkdown(perfData, funcData, env);
  fs.writeFileSync(path.join(outDir, "report.md"), md);

  const allFail = VERSIONS.flatMap((v) =>
    funcData[v.id].flatMap((g) => g.checks).filter((c) => !c.pass).map((c) => `${v.id}: ${c.name}`)
  );
  console.log(`\n报告: ${path.join(outDir, "report.md")}`);
  if (allFail.length) {
    console.error("功能断言失败:\n" + allFail.map((x) => "  - " + x).join("\n"));
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
