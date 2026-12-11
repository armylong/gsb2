'use strict';

const { test, describe } = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const { parse, parseChunks, LayoutIndex } = require('../src/index');

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

// Deterministic PRNG so chunk splits are reproducible.
function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

function splitUtf8(text, seed, maxChunk) {
  const bytes = Buffer.from(text, 'utf8');
  const rand = rng(seed);
  const chunks = [];
  let i = 0;
  while (i < bytes.length) {
    let n = 1 + Math.floor(rand() * (maxChunk || 17));
    if (i + n > bytes.length) n = bytes.length - i;
    chunks.push(bytes.subarray(i, i + n));
    i += n;
  }
  return chunks;
}

// Every chunk boundary in the input, one byte at a time (worst case for split
// multibyte characters and multi-character directives).
function byteChunks(text) {
  const bytes = Buffer.from(text, 'utf8');
  const chunks = [];
  for (let i = 0; i < bytes.length; i++) chunks.push(bytes.subarray(i, i + 1));
  return chunks;
}

// A compact snapshot of everything observable about a parsed run, used to
// compare full imports with arbitrarily split imports.
function snapshot(ix) {
  const scopes = ix.scenarios().map((s) => {
    const view = ix.scenario(s.name);
    return {
      name: s.name,
      state: s.state,
      reason: s.reason,
      fingerprint: s.fingerprint,
      fixtures: view.fixtures,
      aliases: view.aliases.map((a) => ({
        name: a.name, target: a.target, state: a.state, resolved: a.resolved || null,
      })),
      problems: view.problems,
    };
  });
  return JSON.stringify(scopes);
}

// ---------------------------------------------------------------------------
// 1. basic structure: scenarios, fixtures, refs, aliases
// ---------------------------------------------------------------------------

describe('structure', () => {
  test('parses scenarios, fixtures, aliases and resolves chains', () => {
    const ix = parse([
      'scenario 主舞台',
      'fixture P1 pos=0,0 aim=1,2 ch=11',
      'fixture P2 pos=12,4 ch=12 note: 前区面光',
      'ref 面光 -> P1',
      'ref L1 -> P2',
      'ref L2 -> L1',
      'end',
    ].join('\n'));

    const s = ix.scenario('主舞台');
    assert.equal(s.state, 'complete');
    assert.equal(s.fixtures.length, 2);
    assert.deepEqual(s.fixtures[0], {
      id: 'P1', scenario: '主舞台', pos: '0,0', aim: '1,2', ch: 11,
    });
    assert.equal(s.fixtures[1].note.lines, 1);
    assert.deepEqual(ix.resolve('面光').chain, ['面光', 'P1']);
    assert.deepEqual(ix.resolve('L2').chain, ['L2', 'L1', 'P2']);
    assert.equal(ix.resolve('L2').fixture, 'P2');
    assert.equal(ix.completeScenarios.length, 1);
  });

  test('multiple scenarios stay independent and complete in input order', () => {
    const ix = parse([
      'scenario A',
      'fixture a1 pos=0,0',
      'ref r -> a1',
      'end',
      'scenario B',
      'fixture b1 pos=1,1',
      'ref s -> b1',
      'end',
    ].join('\n'));
    assert.deepEqual(ix.completeScenarios.map((s) => s.name), ['A', 'B']);
    assert.equal(ix.scenario('A').fixtures.length, 1);
    assert.equal(ix.scenario('B').fixtures.length, 1);
  });

  test('scale=3 coordinates and escaped spaces in names', () => {
    const ix = parse([
      'scenario S',
      'fixture A\\ B pos=1,2,3',
      'ref 左\\ 侧 -> A\\ B',
      'end',
    ].join('\n'));
    const s = ix.scenario('S');
    assert.equal(s.state, 'complete');
    assert.equal(s.fixtures[0].id, 'A B');
    assert.equal(ix.resolve('左 侧').fixture, 'A B');
  });
});

// ---------------------------------------------------------------------------
// 2. forward references (declared later in the same section)
// ---------------------------------------------------------------------------

describe('forward references', () => {
  test('alias may reference a fixture declared later in the same scenario', () => {
    const ix = parse([
      'scenario S',
      'ref 主光 -> F10',
      'fixture F10 pos=5,5',
      'end',
    ].join('\n'));
    assert.equal(ix.scenario('S').state, 'complete');
    assert.equal(ix.resolve('主光').fixture, 'F10');
  });

  test('alias may reference another alias declared later (chain closes forward)', () => {
    const ix = parse([
      'scenario S',
      'ref A -> B',
      'ref B -> C',
      'fixture F ch=3',
      'ref C -> F',
      'end',
    ].join('\n'));
    assert.equal(ix.scenario('S').state, 'complete');
    assert.deepEqual(ix.resolve('A').chain, ['A', 'B', 'C', 'F']);
  });

  test('a reference across scenario sections only resolves if the name is global', () => {
    // Target in another section is a legal *global* name, but a scenario
    // itself must not be executable until what it references exists.
    const ix = parse([
      'scenario A',
      'ref r -> late',
      'end',
      'scenario B',
      'fixture late pos=0,0',
      'end',
    ].join('\n'));
    // `r` is declared in A; the fixture is declared in B (a different section).
    // It resolves because the namespace is global and the record exists by EOF.
    assert.equal(ix.scenario('A').state, 'complete');
    assert.equal(ix.resolve('r').fixture, 'late');
    // B is not modified by A: the fixture is still B's.
    assert.equal(ix.scenario('B').fixtures.length, 1);
  });

  test('a forward reference that never arrives keeps the scenario incomplete', () => {
    const ix = parse([
      'scenario S',
      'ref r -> nowhere',
      'fixture F pos=0,0',
      'end',
    ].join('\n'));
    const s = ix.scenario('S');
    assert.equal(s.state, 'incomplete');
    assert.equal(s.problems.length, 1);
    assert.equal(s.problems[0].code, 'E_MISSING_REF');
  });
});

// ---------------------------------------------------------------------------
// 3. notes: inline, multi-line, split multibyte
// ---------------------------------------------------------------------------

describe('notes', () => {
  test('multi-line note keeps every line and reports its line count', () => {
    const ix = parse([
      'scenario S',
      'fixture F note:',
      '  第一行 说明',
      '  第二行 说明',
      'endnote',
      'end',
    ].join('\n'));
    const f = ix.scenario('S').fixtures[0];
    assert.equal(f.note.lines, 2);
  });

  test('note content is byte-identical across full vs byte-split imports', () => {
    const text = [
      '﻿scenario S',
      'fixture F note: 多字节字符会被切开',
      'fixture G note:',
      '  长说明 with 中文 and ÿ mixed',
      '  second line',
      'endnote',
      'end',
    ].join('\r\n');
    const full = parse(text);
    const split = parseChunks(byteChunks(text));
    assert.equal(snapshot(full), snapshot(split));
  });

  test('inline note text is retained only when asked', () => {
    const text = ['scenario S', 'fixture F note: hello 世界', 'end'].join('\n');
    const lean = parse(text);
    assert.equal(lean.scenario('S').fixtures[0].noteText, undefined);
    const rich = parse(text, { retainNoteText: true });
    assert.equal(rich.scenario('S').fixtures[0].noteText, 'hello 世界');
  });
});

// ---------------------------------------------------------------------------
// 4. split-import equivalence: every byte boundary
// ---------------------------------------------------------------------------

describe('chunk splitting', () => {
  const manifest = [
    '# 舞美灯位配置',
    'scenario 主舞台',
    'fixture P1 pos=0,0 aim=1,2 ch=11',
    'fixture P2 pos=12,4 ch=12 note: 前区面光',
    'ref 面光 -> P1',
    'ref L1 -> P2',
    'ref L2 -> L1',
    'fixture P3 note:',
    '  第三排支架',
    '  需要复核高度',
    'endnote',
    'ref 支架 -> P3',
    'end',
    'scenario 侧舞台',
    'fixture S1 pos=3,1',
    'ref 侧光 -> S1',
    'end',
  ].join('\n');

  test('one byte per chunk matches a single write', () => {
    const whole = parse(manifest);
    const split = parseChunks(byteChunks(manifest));
    assert.equal(snapshot(whole), snapshot(split));
  });

  test('random chunk boundaries match a single write (100 seeds)', () => {
    const whole = parse(manifest);
    for (let seed = 1; seed <= 100; seed++) {
      const split = parseChunks(splitUtf8(manifest, seed, 37));
      assert.equal(snapshot(whole), snapshot(split), `seed ${seed}`);
    }
  });

  test('no trailing newline and CRLF endings are handled', () => {
    const crlf = manifest.replace(/\n/g, '\r\n') + '\r\n';
    const whole = parse(crlf);
    const split = parseChunks(byteChunks(crlf));
    assert.equal(snapshot(whole), snapshot(split));
  });

  test('BOM split across chunk boundaries is stripped', () => {
    const text = '﻿scenario S\nfixture F pos=0,0\nend';
    const split = parseChunks(byteChunks(text));
    assert.deepEqual(split.completeScenarios.map((s) => s.name), ['S']);
    assert.equal(split.scenario('S').fixtures[0].id, 'F');
  });

  test('BOM spread over three single-byte chunks', () => {
    const bytes = Buffer.from('﻿scenario S\nend', 'utf8');
    const chunks = [bytes.subarray(0, 1), bytes.subarray(1, 2), bytes.subarray(2)];
    const ix = parseChunks(chunks);
    assert.deepEqual(ix.scenarios().map((s) => s.name), ['S']);
  });
});

// ---------------------------------------------------------------------------
// 5. completeness rules
// ---------------------------------------------------------------------------

describe('completeness', () => {
  test('an unclosed scenario is not in the executable list', () => {
    const ix = parse([
      'scenario S',
      'fixture F pos=0,0',
    ].join('\n'));
    assert.equal(ix.completeScenarios.length, 0);
    const s = ix.scenario('S');
    assert.equal(s.state, 'incomplete');
    assert.equal(s.problems[0].code, 'E_UNCLOSED_SCENARIO');
  });

  test('a complete scenario becomes visible as soon as its end is read', () => {
    const { LayoutParser } = require('../src/parser');
    const seen = [];
    const hooked = new LayoutParser({ onScenarioComplete: (s) => seen.push(s.name) });
    hooked.write('scenario A\nfixture f pos=0,0\nend\n');
    // The scenario is complete before the whole run ends.
    assert.deepEqual(seen, ['A']);
    assert.equal(hooked.scopes[0].state, 2 /* COMPLETE */);
    // Feed a second, still-open scenario.
    hooked.write('scenario B\nfixture g pos=1,1\n');
    assert.deepEqual(seen, ['A']);
    hooked.end();
    assert.deepEqual(seen, ['A']);
  });

  test('later input only extends old references; it never rewrites a complete scenario', () => {
    const { LayoutParser } = require('../src/parser');
    const before = [];
    const p = new LayoutParser({ onScenarioComplete: (s) => before.push(s) });
    p.write('scenario A\nfixture f pos=0,0\nref r -> f\nend\n');
    assert.equal(before.length, 1);
    const a = p.scopes[0];
    assert.equal(a.state, 2);
    const fxEndBefore = a.fxEnd;
    const fpBefore = a.fingerprint;
    // More scenarios after A must not touch A.
    p.write('scenario B\nfixture g pos=9,9\nref later -> g\nend\n');
    p.end();
    assert.equal(a.state, 2);
    assert.equal(a.fxEnd, fxEndBefore);
    assert.equal(a.fingerprint, fpBefore);
    // A completed exactly once (B completing too is expected and fine).
    assert.equal(before.filter((x) => x.name === 'A').length, 1);
  });

  test('a scenario with a syntax error never becomes executable', () => {
    const ix = parse([
      'scenario S',
      'fixture F pos=nonsense',
      'end',
    ].join('\n'));
    assert.equal(ix.completeScenarios.length, 0);
    assert.equal(ix.scenario('S').state, 'incomplete');
  });
});

// ---------------------------------------------------------------------------
// 6. diagnostics: missing refs, cycles, duplicates with canonical locations
// ---------------------------------------------------------------------------

describe('diagnostics', () => {
  test('missing reference reports scenario:line:column', () => {
    const ix = parse([
      'scenario S',
      'fixture F pos=0,0',
      'ref r -> missing_target',
      'end',
    ].join('\n'));
    const p = ix.scenario('S').problems[0];
    assert.equal(p.code, 'E_MISSING_REF');
    assert.equal(p.scenario, 'S');
    assert.equal(p.line, 3);
    assert.equal(p.column, 5);
    assert.equal(p.target, 'missing_target');
    const rep = ix.report()[0];
    assert.equal(rep.location, 'S:3:5');
  });

  test('cycle reports a canonical closed path, once per member, at each location', () => {
    const ix = parse([
      'scenario S',
      'ref a -> b',
      'ref b -> c',
      'ref c -> a',
      'end',
    ].join('\n'));
    const s = ix.scenario('S');
    assert.equal(s.state, 'incomplete');
    const cycles = s.problems.filter((p) => p.code === 'E_CYCLE');
    assert.equal(cycles.length, 3);
    for (const c of cycles) assert.deepEqual(c.path, ['a', 'b', 'c', 'a']);
    assert.deepEqual([cycles[0].line, cycles[1].line, cycles[2].line], [2, 3, 4]);
    assert.deepEqual([cycles[0].column, cycles[1].column, cycles[2].column], [5, 5, 5]);
  });

  test('self-cycle', () => {
    const ix = parse(['scenario S', 'ref a -> a', 'end'].join('\n'));
    assert.deepEqual(ix.scenario('S').problems[0].path, ['a', 'a']);
  });

  test('duplicate fixture id reports both locations', () => {
    const ix = parse([
      'scenario S',
      'fixture F pos=0,0',
      'fixture F pos=1,1',
      'end',
    ].join('\n'));
    const p = ix.scenario('S').problems[0];
    assert.equal(p.code, 'E_DUP_FIXTURE');
    assert.equal(p.fixtureId, 'F');
    assert.equal(p.line, 3);
    assert.equal(p.column, 9);
    assert.equal(p.priorLine, 2);
    assert.equal(p.priorScenario, 'S');
  });

  test('duplicate alias and alias/fixture name collision', () => {
    const ix = parse([
      'scenario S',
      'fixture F pos=0,0',
      'ref F -> F',
      'ref a -> F',
      'ref a -> F',
      'end',
    ].join('\n'));
    const codes = ix.scenario('S').problems.map((p) => p.code);
    assert.deepEqual(codes.sort(), ['E_ALIAS_COLLIDES', 'E_DUP_ALIAS']);
  });

  test('duplicate scenario name is reported and its body is ignored', () => {
    const ix = parse([
      'scenario S',
      'fixture F pos=0,0',
      'end',
      'scenario S',
      'fixture G pos=1,1',
      'end',
    ].join('\n'));
    const s = ix.scenario('S');
    assert.deepEqual(s.fixtures.map((f) => f.id), ['F']); // duplicate body not merged
    const d = ix.diagnostics().find((x) => x.code === 'E_SCOPE_REDEFINED');
    assert.equal(d.line, 4);
    assert.equal(d.firstLine, 1);
  });

  test('each scenario independently reports its own problems', () => {
    const ix = parse([
      'scenario A',
      'fixture a pos=0,0',
      'ref x -> nope',
      'end',
      'scenario B',
      'fixture b pos=0,0',
      'ref y -> also_nope',
      'end',
      'scenario C',
      'fixture c pos=0,0',
      'end',
    ].join('\n'));
    assert.equal(ix.scenario('A').problems[0].target, 'nope');
    assert.equal(ix.scenario('B').problems[0].target, 'also_nope');
    assert.equal(ix.scenario('C').state, 'complete');
    assert.deepEqual(ix.completeScenarios.map((s) => s.name), ['C']);
  });

  test('multibyte text before an error yields code-point columns', () => {
    const ix = parse([
      'scenario S',
      'fixture 前灯 pos=0,0',
      'fixture 前灯 pos=1,1',   // duplicate at code-point column 9
      'end',
    ].join('\n'));
    const p = ix.scenario('S').problems[0];
    assert.equal(p.column, 9); // 'fixture ' = 8 code points, id starts at 9
  });

  test('unknown line kind outside a scenario is a global diagnostic', () => {
    const ix = parse(['bogus directive here', 'scenario S', 'end'].join('\n'));
    const d = ix.diagnostics().find((x) => x.code === 'E_UNKNOWN_KIND');
    assert.equal(d.line, 1);
    assert.equal(d.column, 1);
    assert.equal(d.scenario, null);
  });
});

// ---------------------------------------------------------------------------
// 7. fingerprints
// ---------------------------------------------------------------------------

describe('fingerprints', () => {
  test('same content in different chunkings yields the same fingerprint', () => {
    const text = 'scenario S\nfixture F pos=0,0 note:\n  说明\nendnote\nend\n';
    const a = parse(text);
    const b = parseChunks(splitUtf8(text, 7, 5));
    assert.equal(a.completeScenarios[0].fingerprint, b.completeScenarios[0].fingerprint);
  });

  test('different content yields a different fingerprint', () => {
    const a = parse('scenario S\nfixture F pos=0,0\nend\n');
    const b = parse('scenario S\nfixture F pos=0,1\nend\n');
    assert.notEqual(a.completeScenarios[0].fingerprint, b.completeScenarios[0].fingerprint);
  });
});
