'use strict';

// Memory / throughput benchmark for the large-manifest acceptance run.
//
// Methodology (reproducible):
//   * Run with --expose-gc so baseline and retained measurements are exact.
//   * Baseline = RSS after loading modules and collecting garbage.
//   * Peak     = the highest RSS observed while the manifest is being fed.
//   * Extra    = Peak - Baseline  (this is the figure compared to the budget).
//   * Retained = RSS after finish() and two full collections.
//
// Exit code is 0 when Extra <= the budget (default 128 MiB).

const fs = require('fs');
const path = require('path');
const { LayoutIndex } = require('../src/index');
const { LayoutParser } = require('../src/parser');

const BUDGET_MIB = Number(process.env.SLM_BUDGET_MIB || 128);
const CHUNK = Number(process.env.SLM_CHUNK || 64 * 1024);

function mib(bytes) { return +(bytes / 1048576).toFixed(1); }
function gc() { if (typeof global.gc === 'function') { global.gc(); global.gc(); } }
function rss() { return process.memoryUsage().rss; }

async function run(file, options = {}) {
  const parser = new LayoutParser({ retainNoteText: options.retainNoteText });
  const index = new LayoutIndex(parser);

  gc();
  const baseline = rss();
  let peak = baseline;

  const fd = fs.openSync(file, 'r');
  const buf = Buffer.alloc(CHUNK);
  const started = process.hrtime.bigint();
  let chunkCount = 0;
  let n;
  while ((n = fs.readSync(fd, buf, 0, buf.length)) > 0) {
    index.feed(buf.subarray(0, n));
    chunkCount++;
    const now = rss();
    if (now > peak) peak = now;
  }
  fs.closeSync(fd);
  index.finish();
  const elapsedMs = Number(process.hrtime.bigint() - started) / 1e6;
  const afterFinish = rss();
  if (afterFinish > peak) peak = afterFinish;
  gc();
  const retained = rss();

  const complete = index.completeScenarios.length;
  const scenarios = index.scenarios();
  const incomplete = scenarios.length - complete;
  const problems = index.report();
  const byCode = {};
  for (const p of problems) byCode[p.code] = (byCode[p.code] || 0) + 1;
  const badScenarios = scenarios.filter((s) => s.state !== 'complete');
  const fixtureRows = parser.fxIdLen.length;
  const aliasRows = parser.alNameLen.length;
  const mem = index.memoryReport();

  return {
    file,
    bytes: fs.statSync(file).size,
    chunks: chunkCount,
    chunkBytes: CHUNK,
    elapsedMs: +elapsedMs.toFixed(1),
    mbPerSec: +(fs.statSync(file).size / 1048576 / (elapsedMs / 1000)).toFixed(2),
    scenarios: scenarios.length,
    complete,
    incomplete,
    fixtureRows,
    aliasRows,
    problems: problems.length,
    problemsByCode: byCode,
    incompleteScenarios: badScenarios.map((s) => ({ name: s.name, reason: s.reason, fingerprint: s.fingerprint })),
    baselineMib: mib(baseline),
    peakMib: mib(peak),
    extraMib: mib(peak - baseline),
    retainedMib: mib(retained),
    retainedExtraMib: mib(retained - baseline),
    accountedMib: {
      arena: mib(mem.arenaBytes),
      tables: mib(mem.tableBytes),
      hashes: mib(mem.hashBytes),
      total: mib(mem.totalBytes),
    },
    budgetMib: BUDGET_MIB,
    withinBudget: mib(peak - baseline) <= BUDGET_MIB,
  };
}

function manifest(file) {
  // A digest of the input so a run can be reproduced byte-for-byte.
  const crypto = require('crypto');
  const h = crypto.createHash('sha256');
  const fd = fs.openSync(file, 'r');
  const buf = Buffer.alloc(1 << 20);
  let n;
  while ((n = fs.readSync(fd, buf, 0, buf.length)) > 0) h.update(buf.subarray(0, n));
  fs.closeSync(fd);
  return h.digest('hex');
}

async function main() {
  const file = process.argv[2] || path.join('tmp', 'large-manifest.txt');
  if (!fs.existsSync(file)) {
    process.stderr.write(`缺少清单文件: ${file}\n先运行: node bench/generate.js\n`);
    process.exitCode = 2;
    return;
  }
  // Skip the manifest digest cost from the parse timing by computing it first.
  const sha = manifest(file);
  const result = await run(file);
  result.manifestSha256 = sha;
  if (process.env.SLM_VERIFY_SPLITS === '1') {
    const whole = chunkedSnapshot(file, 64 * 1024);
    result.splitEquivalence = verifySplits(file, whole);
    result.splitEquivalenceWhole = whole;
  }
  process.stdout.write(JSON.stringify(result, null, 2) + '\n');
  if (!result.withinBudget) process.exitCode = 1;
}

// Parse the file with an arbitrary chunk width and hash everything observable,
// so any two chunkings can be compared for exact equivalence.
function chunkedSnapshot(file, width) {
  const crypto = require('crypto');
  const index = new LayoutIndex(new LayoutParser());
  const fd = fs.openSync(file, 'r');
  const buf = Buffer.alloc(width);
  let n;
  while ((n = fs.readSync(fd, buf, 0, buf.length)) > 0) index.feed(Buffer.from(buf.subarray(0, n)));
  fs.closeSync(fd);
  index.finish();
  const h = crypto.createHash('sha256');
  for (const s of index.scenarios()) {
    h.update(s.name + '|' + s.state + '|' + s.fingerprint + '|' + s.fixtures + '|' + s.aliases + '\n');
  }
  for (const r of index.report()) h.update(r.location + '|' + r.code + '|' + r.message + '\n');
  return h.digest('hex');
}

function verifySplits(file, wholeSnapshot) {
  const widths = [1, 3, 17, 64, 1024, 65537];
  const out = [];
  for (const w of widths) {
    const snap = chunkedSnapshot(file, w);
    out.push({ width: w, snapshot: snap, matchesWhole: snap === wholeSnapshot });
  }
  return out;
}

if (require.main === module) main().catch((e) => { process.stderr.write(String(e.stack || e) + '\n'); process.exitCode = 1; });

module.exports = { run, manifest };
