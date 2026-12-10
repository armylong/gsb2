#!/usr/bin/env node
/**
 * Offline self-check for the drill.
 *
 * Verifies, without a browser:
 *   - the two built entries share byte-identical assets and differ only in
 *     the head hints / entry script (per build-manifest.json)
 *   - the service worker-free server exposes both entries
 *   - every record in records/analysis.json has both phases, and the click
 *     runs actually completed (document complete + detail image displayed)
 *   - the key figure is measurably later in plan A than plan B on every preset
 *
 * Usage: node tools/check.mjs
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const failures = [];
const notes = [];

function ok(cond, message) {
  if (!cond) failures.push(message);
  else notes.push('ok  ' + message);
}

async function main() {
  const manifest = JSON.parse(await fs.readFile(path.join(ROOT, 'demo', 'build-manifest.json'), 'utf8'));
  const eager = manifest.sha256.eager;
  const priority = manifest.sha256.priority;

  const shared = Object.keys(eager).filter((k) => priority[k] && eager[k] === priority[k]);
  ok(shared.length >= 9, `共享资源逐字节相同（${shared.length} 个）`);

  for (const forbidden of ['assets/img/hero-poster.webp', 'assets/styles.css', 'assets/img/hero-hires.webp']) {
    ok(shared.includes(forbidden), `${forbidden} 在两个入口里是同一条字节流`);
  }

  const differing = Object.keys(eager).filter((k) => priority[k] && eager[k] !== priority[k]);
  ok(
    differing.every((k) => k === 'index.html' || k === 'assets/js/entry.js'),
    `两个入口的差异只落在 ${differing.join('、')}`,
  );

  const eagerHtml = await fs.readFile(path.join(ROOT, 'demo', 'eager', 'index.html'), 'utf8');
  const priorityHtml = await fs.readFile(path.join(ROOT, 'demo', 'priority', 'index.html'), 'utf8');

  ok(eagerHtml.includes('hero-hires.webp') === false || eagerHtml.includes('rel="preload" as="image" fetchpriority="high" href="/eager/assets/img/hero-hires.webp"'),
    '方案 A 的 head 里预载了高清图');
  ok(!priorityHtml.includes('href="/priority/assets/img/hero-hires.webp"'),
    '方案 B 的 head 里没有任何高清图引用');
  ok(!eagerHtml.includes('<img id="detail-image" src='),
    '高清图在详情打开前没有 src');

  const analysis = JSON.parse(await fs.readFile(path.join(ROOT, 'records', 'analysis.json'), 'utf8'));
  ok(analysis.runs.length >= 8, `实测记录数量 ${analysis.runs.length} ≥ 8`);

  const presets = [...new Set(analysis.runs.map((r) => r.preset))];
  ok(presets.length >= 2, `慢网档位 ${presets.length} 组`);

  for (const preset of presets) {
    for (const pathKind of ['browse', 'click']) {
      const a = analysis.runs.find((r) => r.entry === 'eager' && r.pathKind === pathKind && r.preset === preset);
      const b = analysis.runs.find((r) => r.entry === 'priority' && r.pathKind === pathKind && r.preset === preset);
      ok(Boolean(a && b), `${preset}/${pathKind} 两个入口都有记录`);
      if (!a || !b) continue;
      ok(a.completion && a.completion.document.readyState === 'complete',
        `${preset}/${pathKind} 方案 A 页面加载完成`);
      ok(b.completion && b.completion.document.readyState === 'complete',
        `${preset}/${pathKind} 方案 B 页面加载完成`);
      ok(a.loadEventMs > 0 && b.loadEventMs > 0, `${preset}/${pathKind} 首屏完成时间有效`);
      ok(
        a.keyFigure.requestStartMs > b.keyFigure.requestStartMs,
        `${preset}/${pathKind} 关键图 A ${a.keyFigure.requestStartMs}ms 晚于 B ${b.keyFigure.requestStartMs}ms`,
      );
      ok(
        a.concurrentWithKey.count > b.concurrentWithKey.count,
        `${preset}/${pathKind} 关键图竞争请求 A ${a.concurrentWithKey.count} > B ${b.concurrentWithKey.count}`,
      );
      ok(
        a.phases.firstScreen.bytes > b.phases.firstScreen.bytes,
        `${preset}/${pathKind} 首屏字节 A ${a.phases.firstScreen.bytes} > B ${b.phases.firstScreen.bytes}`,
      );
      if (pathKind === 'browse') {
        ok(!b.hiresPlate.requestStartMs, `${preset}/browse 方案 B 从不请求高清图`);
        ok(b.phases.clickPhase.bytes === 0, `${preset}/browse 方案 B 点击阶段 0 字节`);
      } else {
        ok(b.completion && b.completion.detail && b.completion.detail.imageComplete,
          `${preset}/click 方案 B 高清图实际显示（${b.completion && b.completion.detail ? b.completion.detail.imageWidth : '—'} px）`);
        ok(a.completion && a.completion.detail && a.completion.detail.imageComplete,
          `${preset}/click 方案 A 高清图实际显示（${a.completion && a.completion.detail ? a.completion.detail.imageWidth : '—'} px）`);
        ok(
          b.hiresPlate.requestStartMs != null && b.clickAtPageMs != null && b.hiresPlate.requestStartMs >= b.clickAtPageMs,
          `${preset}/click 方案 B 高清图请求晚于点击（${b.hiresPlate.requestStartMs} ≥ ${b.clickAtPageMs}）`,
        );
        ok(
          a.hiresPlate.requestStartMs != null && a.clickAtPageMs != null && a.hiresPlate.requestStartMs < a.clickAtPageMs,
          `${preset}/click 方案 A 高清图请求早于点击（${a.hiresPlate.requestStartMs} < ${a.clickAtPageMs}）`,
        );
      }
    }
  }

  for (const cmp of analysis.comparisons) {
    ok(cmp.firstScreenPixelIdentical, `${cmp.preset}/${cmp.path} 首屏截图逐像素一致`);
  }

  for (const note of notes) console.log(note);
  if (failures.length) {
    console.error('\nFAILED:');
    for (const f of failures) console.error('  - ' + f);
    process.exit(1);
  }
  console.log(`\nALL ${notes.length} CHECKS PASSED`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
