#!/usr/bin/env node
/**
 * Render the measured facts into docs/measurements.md.
 *
 * Reads records/analysis.json (produced by harness/analyze.mjs) and writes a
 * plain-markdown report: one table per preset, with the key figure's discovery
 * and start times, the requests competing with it, and first-screen vs
 * click-phase request bytes for both entries.
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');

const ENTRY_NAME = { eager: 'A · 全部提前', priority: 'B · 关键图优先' };
const PATH_NAME = { browse: '只浏览', click: '立即打开高清图' };

const fmtMs = (n) => (n == null ? '—' : `${Math.round(n)} ms`);
const fmtKB = (n) => (n == null ? '—' : `${(n / 1024).toFixed(1)} KB`);
const fmtB = (n) => (n == null ? '—' : `${n.toLocaleString('en-US')} B`);

function table(rows, headers) {
  const out = [];
  out.push(`| ${headers.join(' | ')} |`);
  out.push(`| ${headers.map(() => '---').join(' | ')} |`);
  for (const row of rows) out.push(`| ${row.join(' | ')} |`);
  return out.join('\n');
}

async function main() {
  const analysis = JSON.parse(await fs.readFile(path.join(ROOT, 'records', 'analysis.json'), 'utf8'));
  const lines = [];
  const chrome = analysis.runs.length ? analysis.runs[0].chromeVersion : null;

  lines.push('# 实测记录：两种入口，两条路径，一组固定慢网');
  lines.push('');
  lines.push(`生成时间：${new Date(analysis.generatedAt).toLocaleString('zh-CN')}　·　浏览器：Chrome ${chrome ? chrome.Browser.replace('Chrome/', '') : '—'}　·　全部数据由 \`harness/run.mjs\` 在真实 Chrome 中采集，\`harness/analyze.mjs\` 整理。`);
  lines.push('');
  lines.push('## 实验设置');
  lines.push('');
  lines.push('- 两个入口：`/eager/`（方案 A，把所有图与代码提前）与 `/priority/`（方案 B，关键图优先、高清图按需）。');
  lines.push('- 两条路径：只浏览（打开页面并等到 `readyState = complete`）；立即打开高清图（页面加载完成后再点“打开高清细节”）。');
  lines.push('- 缓存每次运行都强制关闭；同一组慢网由 Chrome 的网络模拟固定注入。');
  lines.push('');

  for (const preset of [...new Set(analysis.runs.map((r) => r.preset))]) {
    const presetRuns = analysis.runs.filter((r) => r.preset === preset);
    lines.push(`## 慢网 ${preset}　${presetRuns[0].presetDetail}`);
    lines.push('');
    lines.push('### 关键图：何时发现、何时真正开始');
    lines.push('');
    const rows = [];
    for (const run of presetRuns) {
      const k = run.keyFigure;
      const h = run.hiresPlate;
      const hInClick = h && h.requestStartMs != null && run.clickAtPageMs != null
        && h.requestStartMs >= run.clickAtPageMs;
      rows.push([
        `${ENTRY_NAME[run.entry]}`,
        PATH_NAME[run.pathKind],
        fmtMs(k.discoveredMs),
        fmtMs(k.requestStartMs),
        fmtMs(k.discoveryToStartMs),
        fmtMs(k.responseEndMs),
        `${run.concurrentWithKey.count} 个 / ${fmtKB(run.concurrentWithKey.bytes)}`,
        h && h.requestStartMs != null
          ? `${fmtMs(h.requestStartMs)}（${hInClick ? '点击阶段' : '首屏阶段'}）`
          : '未请求',
        run.detailState ? (run.detailState.imageComplete ? '✓ 已显示' : '× 未显示') : '—',
      ]);
    }
    lines.push(table(rows, [
      '入口', '路径', '发现', '开始下载', '发现→开始', '下载完成', '同时占用网络', '高清图开始', '高清图显示',
    ]));
    lines.push('');
    lines.push('### 关键图下载窗口里的竞争者');
    lines.push('');
    for (const run of presetRuns) {
      const items = run.concurrentWithKey.items.slice(0, 6);
      lines.push(`**${ENTRY_NAME[run.entry]} · ${PATH_NAME[run.pathKind]}**（窗口 ${run.concurrentWithKey.windowStart}–${run.concurrentWithKey.windowEnd} ms，共 ${run.concurrentWithKey.count} 个请求）`);
      lines.push('');
      if (items.length) {
        lines.push(table(
          items.map((i) => [`\`${i.path}\``, i.priority || '—', fmtKB(i.bytes), `${i.overlapMs} ms`]),
          ['请求', 'Chrome 优先级', '字节', '重叠'],
        ));
      } else {
        lines.push('窗口内没有其他请求。');
      }
      lines.push('');
    }
    lines.push('### 首屏与点击阶段的请求字节');
    lines.push('');
    const byteRows = [];
    for (const cmp of analysis.comparisons.filter((c) => c.preset === preset)) {
      byteRows.push([
        PATH_NAME[cmp.path],
        `${cmp.firstScreen.eager.count} 个 / ${fmtB(cmp.firstScreen.eager.bytes)}`,
        `${cmp.firstScreen.priority.count} 个 / ${fmtB(cmp.firstScreen.priority.bytes)}`,
        `${cmp.clickPhase.eager.count} 个 / ${fmtB(cmp.clickPhase.eager.bytes)}`,
        `${cmp.clickPhase.priority.count} 个 / ${fmtB(cmp.clickPhase.priority.bytes)}`,
        cmp.firstScreenPixelIdentical ? '✓' : '×',
      ]);
    }
    lines.push(table(byteRows, [
      '路径', 'A 首屏', 'B 首屏', 'A 点击阶段', 'B 点击阶段', '首屏像素一致',
    ]));
    lines.push('');
    lines.push('### 完整请求清单');
    lines.push('');
    for (const run of presetRuns) {
      lines.push(`**${ENTRY_NAME[run.entry]} · ${PATH_NAME[run.pathKind]}**`);
      lines.push('');
      lines.push(table(
        run.requests.map((r) => [
          r.startTime == null ? '（文档）' : `${r.startTime} ms`,
          r.requestStart == null ? '—' : `${r.requestStart} ms`,
          r.responseEnd == null ? '—' : `${r.responseEnd} ms`,
          fmtB(r.bytes),
          r.priority || '—',
          `\`${r.path}\``,
        ]),
        ['发现', '开始', '结束', '字节', 'Chrome 优先级', '请求'],
      ));
      lines.push('');
    }
  }

  lines.push('## 结论：调整优先级到底改了什么');
  lines.push('');
  for (const cmp of analysis.comparisons) {
    const a = analysis.runs.find((r) => r.label === cmp.eager);
    const b = analysis.runs.find((r) => r.label === cmp.priority);
    if (!a || !b) continue;
    lines.push(`### ${PATH_NAME[cmp.path]} · 慢网 ${cmp.preset}`);
    lines.push('');
    lines.push(`- 关键图被发现：A ${fmtMs(cmp.keyFigure.discovered.eager)}，B ${fmtMs(cmp.keyFigure.discovered.priority)}。`);
    lines.push(`- 发现到真正开始下载：A ${fmtMs(cmp.keyFigure.discoveryToStartMs.eager)}，B ${fmtMs(cmp.keyFigure.discoveryToStartMs.priority)}。`);
    lines.push(`- 关键图下载窗口里同时占用管道的请求：A ${a.concurrentWithKey.count} 个（${fmtKB(a.concurrentWithKey.bytes)}），B ${b.concurrentWithKey.count} 个（${fmtKB(b.concurrentWithKey.bytes)}）。`);
    lines.push(`- 首屏请求字节：A ${fmtB(cmp.firstScreen.eager.bytes)}，B ${fmtB(cmp.firstScreen.priority.bytes)}。`);
    lines.push(`- 点击阶段请求字节：A ${fmtB(cmp.clickPhase.eager.bytes)}，B ${fmtB(cmp.clickPhase.priority.bytes)}。`);
    lines.push(`- 首屏完成：A ${fmtMs(cmp.loadEventMs.eager)}，B ${fmtMs(cmp.loadEventMs.priority)}。`);
    lines.push(`- 首屏截图逐像素：${cmp.firstScreenPixelIdentical ? '两边完全一致。' : '两边存在差异。'}`);
    lines.push('');
  }

  lines.push('## 两条路径都能完成');
  lines.push('');
  lines.push(table(
    analysis.runs.map((r) => [
      ENTRY_NAME[r.entry],
      PATH_NAME[r.pathKind],
      r.preset,
      r.completion && r.completion.document ? r.completion.document.readyState : '—',
      r.pathKind === 'click'
        ? (r.detailState && r.detailState.imageComplete ? `✓ ${r.detailState.imageWidth} px` : '×')
        : '（不涉及）',
      r.screenshots && r.screenshots.click ? '已截图' : (r.screenshots && r.screenshots.first ? '首屏已截图' : '—'),
    ]),
    ['入口', '路径', '慢网', '页面状态', '高清图', '截图'],
  ));
  lines.push('');


  // ---- compact phase-bytes sheet -----------------------------------------
  const bytesLines = [];
  bytesLines.push('# 首屏与点击阶段的请求字节（两版产物）');
  bytesLines.push('');
  bytesLines.push('数据来源：`records/analysis.json`，由真实 Chrome ' + (chrome ? chrome.Browser.replace('Chrome/', '') : '—') +
    '（无头模式）在本地服务上采集，缓存全程关闭，慢网由 Chrome 网络模拟固定注入。');
  bytesLines.push('');
  for (const preset of [...new Set(analysis.runs.map((r) => r.preset))]) {
    const presetRuns = analysis.runs.filter((r) => r.preset === preset);
    bytesLines.push(`## 慢网 ${preset}（${presetRuns[0].presetDetail}）`);
    bytesLines.push('');
    bytesLines.push(table(
      analysis.comparisons.filter((c) => c.preset === preset).map((c) => [
        PATH_NAME[c.path],
        `${c.firstScreen.eager.count} 个 / ${fmtB(c.firstScreen.eager.bytes)}`,
        `${c.firstScreen.priority.count} 个 / ${fmtB(c.firstScreen.priority.bytes)}`,
        `${c.clickPhase.eager.count} 个 / ${fmtB(c.clickPhase.eager.bytes)}`,
        `${c.clickPhase.priority.count} 个 / ${fmtB(c.clickPhase.priority.bytes)}`,
        c.firstScreenPixelIdentical ? '是' : '否',
      ]),
      ['路径', '方案 A 首屏', '方案 B 首屏', '方案 A 点击阶段', '方案 B 点击阶段', '首屏截图逐像素一致'],
    ));
    bytesLines.push('');
    const cmpBrowse = analysis.comparisons.find((c) => c.preset === preset && c.path === 'browse');
    const cmpClick = analysis.comparisons.find((c) => c.preset === preset && c.path === 'click');
    if (cmpBrowse) {
      bytesLines.push(`两版首屏字节差 ${fmtB(cmpBrowse.firstScreen.eager.bytes - cmpBrowse.firstScreen.priority.bytes)}。` +
        (cmpClick ? `点击路径下方案 B 点击阶段另有 ${fmtB(cmpClick.clickPhase.priority.bytes)}（高清图本身），方案 A 点击阶段 ${fmtB(cmpClick.clickPhase.eager.bytes)}（高清图在首屏已下完，点击直接命中）。` : ''));
      bytesLines.push('');
    }
  }
  await fs.writeFile(path.join(ROOT, 'docs', 'bytes-by-phase.md'), bytesLines.join('\n'));
  console.log('wrote docs/bytes-by-phase.md');
  await fs.mkdir(path.join(ROOT, 'docs'), { recursive: true });
  await fs.writeFile(path.join(ROOT, 'docs', 'measurements.md'), lines.join('\n'));
  console.log('wrote docs/measurements.md');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
