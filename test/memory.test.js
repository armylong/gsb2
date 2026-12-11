'use strict';

// Memory acceptance test. It is skipped unless SLM_BENCH=1 so the normal test
// run stays fast; CI (and the reviewer) can run it explicitly:
//
//   SLM_BENCH=1 node --expose-gc --test test/memory.test.js
//
// It generates a 500k-fixture manifest (deterministically) into tmp/, parses it
// and asserts the peak extra RSS stays within the 128 MiB budget.

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const enabled = process.env.SLM_BENCH === '1';
const hasGc = typeof global.gc === 'function';

test('500k-fixture manifest stays within 128 MiB extra memory',
  { skip: !enabled || !hasGc ? 'set SLM_BENCH=1 and run with --expose-gc' : false, timeout: 300000 },
  async () => {
    const { generate } = require('../bench/generate');
    const { run } = require('../bench/bench');
    const dir = path.join(__dirname, '..', 'tmp');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, 'memory-test-manifest.txt');
    const g = generate({ fixtures: 500000, scenarios: 1000 });
    fs.writeFileSync(file, g.text);

    const result = await run(file);
    assert.equal(result.fixtureRows, 500001);
    assert.ok(result.complete > 900, `expected most scenarios complete, got ${result.complete}`);
    assert.ok(result.incomplete >= 1, 'the deliberate failure scenarios are reported');
    assert.ok(result.extraMib <= 128,
      `extra memory ${result.extraMib} MiB exceeds 128 MiB (accounted ${JSON.stringify(result.accountedMib)})`);
  });
