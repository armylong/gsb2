'use strict';

const { LayoutParser } = require('./parser');
const { text, fmtLocation } = require('./errors');

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------
//
// A "run" is one continuous input (a file or a sequence of chunks). Scenarios
// in a run are one of:
//   complete    - syntactically closed, every reference resolves; executable
//   incomplete  - closed but has errors or unresolved references; not executable
//
// Reference resolution looks forward within the run: a scenario may reference
// a fixture id or alias declared later *in the same run* as long as the
// declaration is in the same scenario section. A scenario is only executable
// once all of its references resolve; it does not become executable and later
// lose that state.

class LayoutIndex {
  constructor(parser) {
    this.parser = parser;
    this.finished = false;
  }

  // ---- building -----------------------------------------------------------

  static fromString(input, options) {
    const index = new LayoutIndex(new LayoutParser(options));
    index.feed(input);
    index.finish();
    return index;
  }

  static fromChunks(chunks, options) {
    const index = new LayoutIndex(new LayoutParser(options));
    index.feedMany(chunks);
    index.finish();
    return index;
  }

  static fromReader(reader, options) {
    const index = new LayoutIndex(new LayoutParser(options));
    index.feedReader(reader);
    index.finish();
    return index;
  }

  feed(chunk) {
    if (this.finished) throw new Error('feed() after finish()');
    this.parser.write(chunk);
    return this;
  }

  feedMany(chunks) {
    for (const c of chunks) this.feed(c);
    return this;
  }

  async feedReader(reader) {
    for await (const chunk of reader) this.feed(chunk);
    return this;
  }

  finish() {
    if (this.finished) return this;
    this.parser.end();
    this.finished = true;
    return this;
  }

  // ---- scenario query -----------------------------------------------------

  // Names of scenarios that are closed and every reference resolves.
  get completeScenarios() {
    return this.parser.completeOrder.map((id) => {
      const s = this.parser.scopes[id];
      return { name: s.name, fingerprint: s.fingerprint, line: s.line, column: s.column };
    });
  }

  // All scenarios with state, including incomplete ones and their reasons.
  scenarios() {
    return this.parser.scopes.map((s) => ({
      name: s.name,
      state: s.state === 2 /* COMPLETE */ ? 'complete' : 'incomplete',
      reason: s.state === 2 ? null : (s.reason || 'open'),
      declared: { line: s.line, column: s.column },
      fixtures: s.fxEnd >= 0 ? s.fxEnd - s.fxStart : this.parser.fxIdLen.length - s.fxStart,
      aliases: s.alEnd >= 0 ? s.alEnd - s.alStart : this.parser.alNameLen.length - s.alStart,
      fingerprint: s.fingerprint || null,
      completedAtLine: s.completedAtLine || null,
    }));
  }

  scenario(name) {
    const s = this.parser._scopeByName(name);
    return s ? this._scenarioView(s) : null;
  }

  _scenarioView(s) {
    const p = this.parser;
    const complete = s.state === 2;
    const fixtures = [];
    const fxEnd = s.fxEnd >= 0 ? s.fxEnd : p.fxIdLen.length;
    for (let r = s.fxStart; r < fxEnd; r++) fixtures.push(this._fixtureView(r));
    const aliases = [];
    const alEnd = s.alEnd >= 0 ? s.alEnd : p.alNameLen.length;
    for (let r = s.alStart; r < alEnd; r++) aliases.push(this._aliasView(r));
    const problems = s.problems.map((d) => Object.assign({}, d));
    return {
      name: s.name,
      state: complete ? 'complete' : 'incomplete',
      reason: complete ? null : (s.reason || 'open'),
      declared: { line: s.line, column: s.column },
      fingerprint: complete ? s.fingerprint : null,
      recordLines: complete ? s.recordLines : null,
      fixtures,
      aliases,
      problems,
      omittedProblems: s.omittedProblems,
      omittedErrors: s.omittedErrors,
      errors: s.errors.map((d) => Object.assign({}, d)),
    };
  }

  _fixtureView(r) {
    const p = this.parser;
    const flags = p.fxFlags.get(r);
    const out = {
      id: Buffer.from(p.arena.slice(p.fxIdOff.get(r), p.fxIdLen.get(r))).toString('utf8'),
      scenario: p.scopes[p.fxScope.get(r)].name,
    };
    if (flags & 1) out.pos = Buffer.from(p.arena.slice(p.fxPosOff.get(r), p.fxPosLen.get(r))).toString('utf8');
    if (flags & 2) out.aim = Buffer.from(p.arena.slice(p.fxAimOff.get(r), p.fxAimLen.get(r))).toString('utf8');
    if (flags & 4) out.ch = p.fxCh.get(r);
    if (flags & 8) {
      const sig = p.noteSigs.get(r);
      out.note = { lines: sig[2], digest: sig[0] + ':' + sig[1] };
      if (p.fxTextOff) out.noteText = Buffer.from(p.arena.slice(p.fxTextOff.get(r), p.fxTextLen.get(r))).toString('utf8');
    }
    return out;
  }

  _aliasView(r) {
    const p = this.parser;
    const a = {
      name: Buffer.from(p.arena.slice(p.alNameOff.get(r), p.alNameLen.get(r))).toString('utf8'),
      scenario: p.scopes[p.alScope.get(r)].name,
      line: p.alLine.get(r),
      column: p.alCol.get(r),
      state: ['unresolved', 'resolved', 'missing', 'cycle'][p.alState.get(r)],
      target: Buffer.from(p.arena.slice(p.alTargetOff.get(r), p.alTargetLen.get(r))).toString('utf8'),
    };
    const fx = p.alResolved.get(r) - 1;
    if (fx >= 0) {
      a.resolved = Buffer.from(p.arena.slice(p.fxIdOff.get(fx), p.fxIdLen.get(fx))).toString('utf8');
      a.resolvedScenario = p.scopes[p.fxScope.get(fx)].name;
    }
    return a;
  }

  // Trace a name to its final fixture. Returns the canonical alias chain and
  // the fixture id, or a typed failure. Works for complete and incomplete
  // scenarios: the chain is reconstructed from declared target names, so a
  // cycle or a dangling reference is still described concretely.
  resolve(name, scenarioName) {
    const p = this.parser;
    const aliasRows = p.aliasRows(name, scenarioName);
    if (aliasRows.length > 0) {
      const row = aliasRows[aliasRows.length - 1]; // later declaration wins
      const chain = p.chainNames(row);
      const state = p.alState.get(row);
      if (state === 2 /* MISSING */) {
        return { name, chain, error: { code: 'E_MISSING_REF', missing: chain[chain.length - 1] } };
      }
      if (state === 3 /* CYCLE */) {
        return { name, chain, error: { code: 'E_CYCLE' } };
      }
      const fx = p.alResolved.get(row) - 1;
      if (fx >= 0) {
        return {
          name,
          chain,
          fixture: Buffer.from(p.arena.slice(p.fxIdOff.get(fx), p.fxIdLen.get(fx))).toString('utf8'),
          scenario: p.scopes[p.fxScope.get(fx)].name,
        };
      }
      return { name, chain, error: { code: 'E_MISSING_REF', missing: chain[chain.length - 1] } };
    }
    // Not an alias: it may itself be a fixture id.
    const fx = p.fixtureRowByText(name, scenarioName);
    if (fx >= 0) {
      return {
        name,
        fixture: Buffer.from(p.arena.slice(p.fxIdOff.get(fx), p.fxIdLen.get(fx))).toString('utf8'),
        scenario: p.scopes[p.fxScope.get(fx)].name,
        chain: [],
      };
    }
    return { name, error: { code: 'E_MISSING_REF' } };
  }

  // ---- diagnostics --------------------------------------------------------

  diagnostics() {
    return this.parser.diagnostics.map((d) => Object.assign({}, d));
  }

  // Structured, location-prefixed problem lines suitable for editors / CI.
  report() {
    const p = this.parser;
    const out = [];
    const seen = new Set();
    const push = (d) => {
      const key = (d.scenario || '') + '|' + d.line + '|' + d.column + '|' + d.code + '|' + text(d);
      if (seen.has(key)) return;
      seen.add(key);
      out.push({
        location: fmtLocation(d.scenario || '<global>', { line: d.line, column: d.column }),
        scenario: d.scenario,
        line: d.line,
        column: d.column,
        code: d.code,
        message: text(d),
      });
    };
    for (const d of p.diagnostics) push(d);
    for (const s of p.scopes) for (const d of s.problems) push(d);
    return out;
  }

  // ---- memory -------------------------------------------------------------

  memoryReport() {
    const p = this.parser;
    let tableBytes = 0;
    const add = (v) => { if (v) tableBytes += v.byteLength; };
    add(p.fxIdOff); add(p.fxIdLen); add(p.fxScope); add(p.fxFlags);
    add(p.fxPosOff); add(p.fxPosLen); add(p.fxAimOff); add(p.fxAimLen);
    add(p.fxCh);
    add(p.alNameOff); add(p.alNameLen); add(p.alTargetOff); add(p.alTargetLen);
    add(p.alScope); add(p.alLine); add(p.alCol); add(p.alState); add(p.alResolved);
    add(p.alDepHead); add(p.alLink);
    add(p.nameKind); add(p.nameRef);
    add(p.pendHead);
    const hashBytes =
      p.names.slots.byteLength + p.names.off.byteLength + p.names.len.byteLength +
      p.pending.slots.byteLength + p.pending.off.byteLength + p.pending.len.byteLength +
      p.scopeIndex.slots.byteLength + p.scopeIndex.off.byteLength + p.scopeIndex.len.byteLength;
    return {
      arenaBytes: p.arena.byteLength,
      arenaUsed: p.arena.length,
      tableBytes,
      hashBytes,
      totalBytes: p.arena.byteLength + tableBytes + hashBytes,
      heapUsed: process.memoryUsage().heapUsed,
      rss: process.memoryUsage().rss,
    };
  }
}

// ---------------------------------------------------------------------------
// Convenience single-shot helpers
// ---------------------------------------------------------------------------

function parse(input, options) {
  return LayoutIndex.fromString(input, options);
}

function parseChunks(chunks, options) {
  return LayoutIndex.fromChunks(chunks, options);
}

module.exports = { LayoutIndex, parse, parseChunks, LayoutParser };
