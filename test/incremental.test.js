'use strict';

const { test, describe } = require('node:test');
const assert = require('node:assert');
const { parse, parseChunks, LayoutIndex, LayoutParser } = require('../src/index');

function byteChunks(text) {
  const bytes = Buffer.from(text, 'utf8');
  const chunks = [];
  for (let i = 0; i < bytes.length; i++) chunks.push(bytes.subarray(i, i + 1));
  return chunks;
}

// ---------------------------------------------------------------------------
// Incremental completeness: the executable list grows exactly when a
// scenario closes with all references satisfied.
// ---------------------------------------------------------------------------

describe('incremental visibility', () => {
  test('the public onScenarioComplete option fires when a scenario closes', () => {
    const seen = [];
    const p = new LayoutParser({ onScenarioComplete: (s) => seen.push(s.name) });
    p.write('scenario A\nfixture F pos=0,0\nend\n');
    assert.deepEqual(seen, ['A']);
  });

  test('a scenario enters the executable list the moment its end line is read', () => {
    const p = new LayoutParser();
    const completed = [];
    p._onComplete = (s) => completed.push(s.name);

    p.write('scenario A\n');
    p.write('fixture F pos=0,0\n');
    p.write('ref r -> F\n');
    assert.equal(p.completeOrder.length, 0, 'open scenario is not executable');
    p.write('end\n');
    assert.deepEqual(completed, ['A']);
    assert.equal(p.completeOrder.length, 1);

    p.write('scenario B\nfixture G pos=1,1\n'); // never closed yet
    assert.equal(p.completeOrder.length, 1, 'still only A');
    p.end();
    // B was closed by EOF but has no end and is therefore incomplete.
    assert.equal(p.completeOrder.length, 1);
  });

  test('a scenario whose last reference resolves on the final line before end completes without waiting for EOF', () => {
    const p = new LayoutParser();
    const completed = [];
    p._onComplete = (s) => completed.push(s.name);
    p.write('scenario A\nref r -> F\n');   // forward ref, unresolved
    assert.equal(p.completeOrder.length, 0);
    p.write('fixture F pos=0,0\n');        // resolves r
    assert.equal(p.completeOrder.length, 0, 'section not closed yet');
    p.write('end\n');
    assert.deepEqual(completed, ['A']);
  });

  test('a name declared in a later section does not retroactively make an earlier section executable before it is read', () => {
    const p = new LayoutParser();
    p.write('scenario A\nref r -> later\nend\n');
    assert.equal(p.completeOrder.length, 0, 'r is unresolved at this point');
    p.write('scenario B\nfixture later pos=0,0\nend\n');
    assert.deepEqual(p.completeOrder.map((id) => p.scopes[id].name), ['A', 'B']);
  });

  test('once complete, a scenario fingerprint never changes as more input arrives', () => {
    const p = new LayoutParser();
    p.write('scenario A\nfixture F pos=0,0\nend\n');
    const fp = p.scopes[0].fingerprint;
    p.write('scenario B\nfixture G pos=1,1\nend\n');
    p.write('scenario C\nfixture H pos=2,2\nend\n');
    assert.equal(p.scopes[0].fingerprint, fp);
    assert.equal(p.scopes[0].state, 2);
  });
});

// ---------------------------------------------------------------------------
// Forward references across sections and forward alias chains
// ---------------------------------------------------------------------------

describe('references', () => {
  test('alias referencing an alias declared later in the same section', () => {
    const ix = parse([
      'scenario S',
      'ref outer -> middle',
      'ref middle -> inner',
      'fixture F pos=0,0',
      'ref inner -> F',
      'end',
    ].join('\n'));
    assert.equal(ix.scenario('S').state, 'complete');
    assert.deepEqual(ix.resolve('outer').chain, ['outer', 'middle', 'inner', 'F']);
  });

  test('alias referencing a fixture declared later in the same section', () => {
    const ix = parse(['scenario S', 'ref r -> F', 'fixture F pos=0,0', 'end'].join('\n'));
    assert.equal(ix.scenario('S').state, 'complete');
  });

  test('diamond dependency resolves once and both aliases point at the same fixture', () => {
    const ix = parse([
      'scenario S',
      'fixture F pos=0,0',
      'ref left -> base',
      'ref right -> base',
      'ref base -> F',
      'end',
    ].join('\n'));
    assert.equal(ix.resolve('left').fixture, 'F');
    assert.equal(ix.resolve('right').fixture, 'F');
  });

  test('a long alias chain (10k links) resolves iteratively without stack overflow', () => {
    const lines = ['scenario S'];
    for (let i = 0; i < 10000; i++) lines.push(`ref a${i} -> a${i + 1}`);
    lines.push('fixture a10000 pos=0,0');
    lines.push('end');
    const ix = parse(lines.join('\n'));
    assert.equal(ix.scenario('S').state, 'complete');
    const r = ix.resolve('a0');
    assert.equal(r.fixture, 'a10000');
    assert.equal(r.chain.length, 10001);
  });

  test('a long cycle chain is classified without stack overflow', () => {
    const lines = ['scenario S'];
    for (let i = 0; i < 10000; i++) lines.push(`ref c${i} -> c${(i + 1) % 10000}`);
    lines.push('end');
    const ix = parse(lines.join('\n'));
    const s = ix.scenario('S');
    assert.equal(s.state, 'incomplete');
    // Problems are capped to bound memory; every stored one is a cycle and
    // the remainder is reported as omitted rather than dropped silently.
    const cycles = s.problems.filter((p) => p.code === 'E_CYCLE');
    assert.ok(cycles.length > 0);
    assert.equal(s.problems.length + s.omittedProblems, 10000);
    assert.ok(s.omittedProblems >= 0);
  });
});

// ---------------------------------------------------------------------------
// Chunk-split equivalence for problematic manifests too
// ---------------------------------------------------------------------------

describe('split equivalence on error manifests', () => {
  const bad = [
    'scenario A',
    'fixture F pos=0,0',
    'ref x -> missing',
    'end',
    'scenario B',
    'ref a -> b',
    'ref b -> a',
    'ref a -> b',
    'end',
    'scenario A',
    'fixture G pos=1,1',
    'end',
  ].join('\n');

  test('byte-split and full imports agree on all diagnostics', () => {
    const whole = parse(bad);
    const split = parseChunks(byteChunks(bad));
    assert.deepEqual(whole.report(), split.report());
    assert.equal(JSON.stringify(whole.scenarios()), JSON.stringify(split.scenarios()));
  });

  test('splitting inside a multibyte character does not shift columns', () => {
    const text = ['scenario A', 'fixture 灯 pos=0,0', 'fixture 灯 pos=1,1', 'end'].join('\n');
    const whole = parse(text);
    const split = parseChunks(byteChunks(text));
    assert.equal(JSON.stringify(whole.report()), JSON.stringify(split.report()));
  });
});
