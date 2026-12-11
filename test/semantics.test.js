'use strict';

const { test, describe } = require('node:test');
const assert = require('node:assert');
const { execFileSync } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { parse } = require('../src/index');

// ---------------------------------------------------------------------------
// Cross-section / cross-scenario edge cases
// ---------------------------------------------------------------------------

describe('cross-scenario references', () => {
  test('a cycle spanning scenarios reports the same canonical loop in each', () => {
    const ix = parse([
      'scenario A', 'ref a -> b', 'end',
      'scenario B', 'ref b -> a', 'end',
    ].join('\n'));
    const a = ix.scenario('A').problems.find((p) => p.code === 'E_CYCLE');
    const b = ix.scenario('B').problems.find((p) => p.code === 'E_CYCLE');
    assert.deepEqual(a.path, ['a', 'b', 'a']);
    assert.deepEqual(b.path, ['a', 'b', 'a']);
    assert.equal(a.scenario, 'A');
    assert.equal(b.scenario, 'B');
  });

  test('a lead-in from another scenario is shown before the loop', () => {
    const ix = parse([
      'scenario A', 'ref x -> a', 'end',
      'scenario B', 'ref a -> b', 'end',
      'scenario C', 'ref b -> a', 'end',
    ].join('\n'));
    const x = ix.scenario('A').problems.find((p) => p.code === 'E_CYCLE');
    assert.deepEqual(x.path, ['x', 'a', 'b', 'a']);
  });

  test('duplicate fixture id across scenarios names the prior scenario and line', () => {
    const ix = parse([
      'scenario A', 'fixture F pos=0,0', 'end',
      'scenario B', 'fixture F pos=1,1', 'end',
    ].join('\n'));
    const p = ix.scenario('B').problems[0];
    assert.equal(p.code, 'E_DUP_FIXTURE');
    assert.equal(p.priorScenario, 'A');
    assert.equal(p.priorLine, 2);
    // A itself stays complete; B is not.
    assert.equal(ix.scenario('A').state, 'complete');
    assert.equal(ix.scenario('B').state, 'incomplete');
  });

  test('forward reference into a later scenario resolves and the earlier one completes after', () => {
    const ix = parse([
      'scenario A', 'ref r -> late', 'end',
      'scenario B', 'fixture late pos=0,0', 'end',
    ].join('\n'));
    assert.equal(ix.resolve('r', 'A').fixture, 'late');
    assert.deepEqual(ix.completeScenarios.map((s) => s.name).sort(), ['A', 'B']);
  });
});

// ---------------------------------------------------------------------------
// Duplicate scenario body is ignored, not merged
// ---------------------------------------------------------------------------

describe('duplicate scenario name', () => {
  test('the second body does not alter the first scenario or the namespace', () => {
    const ix = parse([
      'scenario S',
      'fixture F pos=0,0',
      'end',
      'scenario S',
      'fixture G pos=1,1',
      'ref rg -> G',
      'end',
    ].join('\n'));
    const s = ix.scenario('S');
    assert.deepEqual(s.fixtures.map((f) => f.id), ['F']);
    assert.deepEqual(s.aliases, []);
    // The first S remains complete and executable.
    assert.equal(ix.completeScenarios.map((x) => x.name).includes('S'), true);
    const d = ix.diagnostics().find((x) => x.code === 'E_SCOPE_REDEFINED');
    assert.equal(d.line, 4);
    assert.equal(d.firstLine, 1);
    // G was in the ignored body, so it is not a name anything can resolve.
    assert.equal(ix.resolve('G').error.code, 'E_MISSING_REF');
  });
});

// ---------------------------------------------------------------------------
// CLI behaviour (exit codes, split equivalence)
// ---------------------------------------------------------------------------

describe('cli', () => {
  const bin = path.join(__dirname, '..', 'bin', 'slm.js');

  function run(args, input) {
    try {
      const out = execFileSync(process.execPath, [bin, ...args], {
        input,
        encoding: 'utf8',
        env: Object.assign({}, process.env, { SLM_NO_REEXEC: '1' }),
      });
      return { status: 0, out };
    } catch (e) {
      return { status: e.status, out: (e.stdout || '') + (e.stderr || '') };
    }
  }

  test('exit 0 for an all-complete manifest, 1 when any scenario is incomplete', () => {
    const good = run(['--check', '-'], 'scenario A\nfixture F pos=0,0\nend\n');
    assert.equal(good.status, 0);
    const bad = run(['--check', '-'], 'scenario A\nref r -> missing\nend\n');
    assert.equal(bad.status, 1);
  });

  test('--chunk 1 matches a whole-file parse', () => {
    const text = 'scenario A\nfixture F pos=0,0\nref r -> F\nend\n';
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'slm-'));
    const file = path.join(dir, 'm.txt');
    fs.writeFileSync(file, text);
    const whole = run(['--json', file], undefined).out;
    const chunked = run(['--json', '--chunk', '1', file], undefined).out;
    assert.equal(whole, chunked);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  test('reads from stdin when no file is given', () => {
    const out = run(['--check'], 'scenario A\nfixture F pos=0,0\nend\n');
    assert.equal(out.status, 0);
  });
});
