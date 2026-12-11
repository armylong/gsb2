'use strict';

// One-shot reproducible acceptance run:
//   1. Generates the large manifest twice and confirms identical bytes.
//   2. Parses it whole and with several chunk widths, confirming every
//      observable result is identical.
//   3. Asserts the executable/incomplete split and the diagnostic inventory.
//   4. Prints a compact JSON verdict; exits non-zero on any violation.
//
// Usage:
//   node --expose-gc bench/verify.js [--fixtures N] [--scenarios N] [--budget MiB]

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { generate } = require('./generate');
const { manifest } = require('./bench');
const { LayoutIndex } = require('../src/index');
const { LayoutParser } = require('../src/parser');

const args = {};
for (let i = 2; i < process.argv.length; i++) {
  const a = process.argv[i];
  if (a === '--fixtures') args.fixtures = Number(process.argv[++i]);
  else if (a === '--scenarios') args.scenarios = Number(process.argv[++i]);
  else if (a === '--budget') args.budget = Number(process.argv[++i]);
}
const fixtures = args.fixtures || 500000;
const scenarios = args.scenarios || 1000;
const budget = args.budget || 128;

function snapshot(file, width) {
  const index = new LayoutIndex(new LayoutParser());
  const fd = fs.openSync(file, 'r');
  const buf = Buffer.alloc(width);
  let n;
  while ((n = fs.readSync(fd, buf, 0, buf.length)) > 0) index.feed(Buffer.from(buf.subarray(0, n)));
  fs.closeSync(fd);
  index.finish();
  const h = crypto.createHash('sha256');
  for (const s of index.scenarios()) {
    h.update([s.name, s.state, s.fingerprint || '', s.fixtures, s.aliases].join('|') + '\n');
  }
  for (const d of index.report()) h.update([d.location, d.code, d.message].join('|') + '\n');
  return h.digest('hex');
}

function childRun(file, budgetMib) {
  const { execFileSync } = require('child_process');
  const out = execFileSync(process.execPath, [
    '--expose-gc', '--max-semi-space-size=2',
    path.join(__dirname, 'bench.js'), file,
  ], {
    encoding: 'utf8',
    env: Object.assign({}, process.env, { SLM_BUDGET_MIB: String(budgetMib) }),
  });
  return JSON.parse(out);
}

async function main() {
  const dir = path.join(__dirname, '..', 'tmp');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'verify-manifest.txt');
  const file2 = path.join(dir, 'verify-manifest-2.txt');

  let g1 = generate({ fixtures, scenarios });
  fs.writeFileSync(file, g1.text);
  let g2 = generate({ fixtures, scenarios });
  fs.writeFileSync(file2, g2.text);
  const deterministic = g1.text === g2.text;
  fs.rmSync(file2, { force: true });
  g1 = null; g2 = null;

  // Measure parsing in a fresh child process so the generator's allocations do
  // not distort the memory baseline.
  const result = childRun(file, budget);
  const sha = manifest(file);

  const widths = [1, 3, 17, 64, 1024, 65537];
  const whole = snapshot(file, 64 * 1024);
  const splits = widths.map((w) => ({ width: w, snapshot: snapshot(file, w) }));
  const splitsMatch = splits.every((s) => s.snapshot === whole);

  const scenariosOut = result.incompleteScenarios;
  const accepted = {
    deterministic,
    splitsMatch,
    fixtureRows: result.fixtureRows === fixtures + 1,
    mostComplete: result.complete > scenarios * 0.9,
    someIncomplete: result.incomplete >= 1,
    withinBudget: result.extraMib <= budget,
    hasMissing: (result.problemsByCode.E_MISSING_REF || 0) >= 1,
    hasCycle: (result.problemsByCode.E_CYCLE || 0) >= 1,
    hasDuplicate: (result.problemsByCode.E_DUP_FIXTURE || 0) >= 1,
  };
  const ok = Object.values(accepted).every(Boolean);

  const verdict = {
    ok,
    manifest: { file, bytes: result.bytes, sha256: sha },
    generation: { deterministic },
    splitEquivalence: { widths, matchesWhole: splitsMatch, wholeSnapshot: whole },
    parse: {
      elapsedMs: result.elapsedMs,
      mbPerSec: result.mbPerSec,
      scenarios: result.scenarios,
      complete: result.complete,
      incomplete: result.incomplete,
      fixtureRows: result.fixtureRows,
      aliasRows: result.aliasRows,
    },
    memory: {
      baselineMib: result.baselineMib,
      peakMib: result.peakMib,
      extraMib: result.extraMib,
      retainedExtraMib: result.retainedExtraMib,
      accountedMib: result.accountedMib,
      budgetMib: budget,
    },
    diagnostics: result.problemsByCode,
    incompleteScenarios: scenariosOut,
    accepted,
  };
  process.stdout.write(JSON.stringify(verdict, null, 2) + '\n');
  if (!ok) process.exitCode = 1;
}

main().catch((e) => {
  process.stderr.write(String(e && e.stack ? e.stack : e) + '\n');
  process.exitCode = 1;
});
