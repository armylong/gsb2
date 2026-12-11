'use strict';

const crypto = require('crypto');
const { ByteLineStream } = require('./stream');
const { ByteArena, U32Vec, U8Vec } = require('./vec');
const { KeyIndex } = require('./dict');
const { tokenEnd, skipSpace, hasEscape, unescapeInto, codePointLength } = require('./tokens');

// Alias resolution states.
const UNRESOLVED = 0;
const RESOLVED = 1;
const MISSING = 2;
const CYCLE = 3;

// Fixture flags.
const F_POS = 1;
const F_AIM = 2;
const F_CH = 4;
const F_NOTE = 8;

const FIELD_POS = 1;
const FIELD_AIM = 2;
const FIELD_CH = 3;
const FIELD_NAMES = { 1: 'pos', 2: 'aim', 3: 'ch' };

const KIND_FIXTURE = 1;
const KIND_ALIAS = 2;

// Scenario states.
const OPEN = 0;        // currently being read
const CLOSED = 1;      // section closed, may still have unresolved refs
const COMPLETE = 2;    // closed and every reference resolved
const INCOMPLETE = 3;  // final: has errors / missing refs / cycles

const MAX_PROBLEMS = 4000; // per scenario
const MAX_DIAGNOSTICS = 8000; // global
const MAX_NAME_LEN = 1 << 16;

class LayoutParser {
  constructor(options = {}) {
    this.opts = options || {};
    this.retainNoteText = !!this.opts.retainNoteText;
    this.arena = new ByteArena();

    // ---- fixtures ----
    this.fxIdOff = new U32Vec(1);
    this.fxIdLen = new U32Vec(1);
    this.fxScope = new U32Vec(1);
    this.fxFlags = new U8Vec(1);
    this.fxPosOff = new U32Vec(1);
    this.fxPosLen = new U32Vec(1);
    this.fxAimOff = new U32Vec(1);
    this.fxAimLen = new U32Vec(1);
    this.fxCh = new U32Vec(1);
    this.fxLine = new U32Vec(1);
    this.fxCol = new U32Vec(1);
    // Note signatures are sparse in practice (only a fraction of fixtures
    // carry a note), so they live in one overflow map keyed by fixture row
    // instead of three dense columns over every fixture.
    this.noteSigs = new Map(); // row -> (h1, h2, lines)
    this.fxTextOff = this.retainNoteText ? new U32Vec(1) : null;
    this.fxTextLen = this.retainNoteText ? new U32Vec(1) : null;

    // ---- aliases ----
    this.alNameOff = new U32Vec(1);
    this.alNameLen = new U32Vec(1);
    this.alTargetOff = new U32Vec(1);
    this.alTargetLen = new U32Vec(1);
    this.alScope = new U32Vec(1);
    this.alLine = new U32Vec(1);
    this.alCol = new U32Vec(1);
    this.alState = new U8Vec(1);
    this.alResolved = new U32Vec(1); // fixture row + 1; 0 = none
    this.alDepHead = new U32Vec(1);  // dependents list head (row + 1)
    this.alLink = new U32Vec(1);     // sibling link in dep/pending lists

    // ---- scenario-level notes ----
    this.snH1 = new U32Vec(1);
    this.snH2 = new U32Vec(1);
    this.snLines = new U32Vec(1);
    this.snOff = this.retainNoteText ? new U32Vec(1) : null;
    this.snLen = this.retainNoteText ? new U32Vec(1) : null;

    // ---- global namespace (fixture ids + alias names) ----
    this.names = new KeyIndex(1024, this.arena);
    this.nameKind = new U8Vec(1);
    this.nameRef = new U32Vec(1);

    // ---- names referenced before declaration ----
    this.pending = new KeyIndex(16, this.arena);
    this.pendHead = new U32Vec(1);

    // ---- scenarios ----
    this.scopes = [];
    this.scopeIndex = new KeyIndex(16, this.arena);
    this.current = null;
    this.skipping = false;

    // ---- transient state ----
    this.note = null;
    this.scratch = new Uint8Array(1024);

    // ---- output ----
    this.diagnostics = [];       // global (unattributed) diagnostics
    this.omittedDiagnostics = 0;
    this.completeOrder = [];     // scope ids in completion order
    this._ended = false;
    this._onComplete = typeof this.opts.onScenarioComplete === 'function'
      ? this.opts.onScenarioComplete : null;

    this.stream = new ByteLineStream((bytes, lineNo) => this._onLine(bytes, lineNo));
  }

  // =========================================================================
  // Public API
  // =========================================================================

  write(chunk) {
    if (this._ended) throw new Error('LayoutParser.write() after end()');
    this.stream.write(chunk);
  }

  end() {
    if (this._ended) return this;
    this._ended = true;
    this.stream.end();
    if (this.note) this._unterminatedNote();
    if (this.current) {
      if (this.current.state === OPEN) {
        this._diag(this.current, 'E_UNCLOSED_SCENARIO', this.current.line, this.current.column,
          { scenario: this.current.name });
        this._closeScope(this.current);
      }
      this.current = null;
    }
    this._finalizeAtEof();
    return this;
  }

  get lineNo() {
    return this.stream.lineNo;
  }

  // =========================================================================
  // Line dispatch
  // =========================================================================

  _onLine(bytes, lineNo) {
    const end = bytes.length;

    if (this.skippingNote) {
      const first = skipSpace(bytes, 0, end);
      if (first < end && this._tokenEquals(bytes, first, tokenEnd(bytes, first, end), 'endnote')) this.skippingNote = false;
      return;
    }
    if (this.note) {
      const first = skipSpace(bytes, 0, end);
      if (first < end && this._tokenEquals(bytes, first, tokenEnd(bytes, first, end), 'endnote')) {
        this._finishNote();
        return;
      }
      this._noteLine(bytes);
      return;
    }

    const s = skipSpace(bytes, 0, end);
    if (s >= end) return;            // blank
    if (bytes[s] === 35) return;     // comment

    const wEnd = tokenEnd(bytes, s, end);
    if (this.skipping) {
      // Inside a duplicate scenario body: only `end` and a new `scenario`
      // line are honoured; everything else is ignored.
      if (this._tokenEquals(bytes, s, wEnd, 'end')) { this.skipping = false; return; }
      if (this._tokenEquals(bytes, s, wEnd, 'scenario')) { this.skipping = false; this._parseScenario(bytes, s, wEnd, end, lineNo); return; }
      if (this._tokenStartsWith(bytes, s, wEnd, 'note:')) { this.skippingNote = true; }
      return;
    }
    if (this._tokenEquals(bytes, s, wEnd, 'scenario')) { this._parseScenario(bytes, s, wEnd, end, lineNo); return; }
    if (this._tokenEquals(bytes, s, wEnd, 'end')) { this._parseEnd(bytes, s, lineNo); return; }
    if (this._tokenEquals(bytes, s, wEnd, 'fixture')) { this._parseFixture(bytes, s, wEnd, end, lineNo); return; }
    if (this._tokenEquals(bytes, s, wEnd, 'ref')) { this._parseRef(bytes, s, wEnd, end, lineNo); return; }
    if (this._tokenStartsWith(bytes, s, wEnd, 'note:')) { this._parseScenarioNote(bytes, s, wEnd, end, lineNo); return; }

    this._diag(this.current, 'E_UNKNOWN_KIND', lineNo, this._col(bytes, s),
      { word: Buffer.from(bytes.subarray(s, wEnd)).toString('utf8') });
  }

  _tokenEquals(bytes, s, end, literal) {
    if (end - s !== literal.length) return false;
    for (let k = 0; k < literal.length; k++) {
      if (bytes[s + k] !== literal.charCodeAt(k)) return false;
    }
    return true;
  }

  _tokenStartsWith(bytes, s, end, literal) {
    if (end - s < literal.length) return false;
    return this._tokenEquals(bytes, s, s + literal.length, literal);
  }

  _col(bytes, pos) {
    return codePointLength(bytes, 0, pos) + 1;
  }

  _ensureScratch(n) {
    if (this.scratch.length < n) {
      let cap = this.scratch.length;
      while (cap < n) cap *= 2;
      this.scratch = new Uint8Array(cap);
    }
  }

  // Append canonical (unescaped) bytes of [s,e) to the arena -> [off,len].
  _appendCanon(bytes, s, e) {
    if (!hasEscape(bytes, s, e)) return [this.arena.append(bytes, s, e), e - s];
    this._ensureScratch(e - s);
    const n = unescapeInto(this.scratch, bytes, s, e);
    return [this.arena.append(this.scratch, 0, n), n];
  }

  _str(off, len) {
    return Buffer.from(this.arena.slice(off, len)).toString('utf8');
  }

  // =========================================================================
  // scenario / end
  // =========================================================================

  _parseScenario(bytes, s, wEnd, end, lineNo) {
    const t = skipSpace(bytes, wEnd, end);
    if (t >= end || bytes[t] === 35) {
      this._diag(this.current, 'E_MALFORMED', lineNo, this._col(bytes, s), { what: 'scenario name' });
      return;
    }
    const e = tokenEnd(bytes, t, end);
    const col = this._col(bytes, s);
    const [off, len] = this._appendCanon(bytes, t, e);

    if (this.current && this.current.state === OPEN) {
      this._diag(this.current, 'E_UNCLOSED_SCENARIO', this.current.line, this.current.column,
        { scenario: this.current.name });
      this._closeScope(this.current);
    }
    this.current = null;

    const prior = this.scopeIndex.getSpan(off, len);
    if (prior >= 0) {
      // A repeated scenario name is an error. The duplicate body is skipped
      // entirely: it must not add records to the already-registered scenario,
      // nor pollute the shared namespace with names the original never had.
      const first = this.scopes[prior];
      this._globalError('E_SCOPE_REDEFINED', lineNo, col, {
        scenario: this._str(off, len), firstLine: first.line, firstColumn: first.column,
      });
      this.skipping = true;
      return;
    }

    this.skipping = false;
    const scope = this._newScope(off, len, lineNo, col);
    this.scopeIndex.insertSpan(off, len);
    this.current = scope;
  }

  _newScope(off, len, line, column) {
    const scope = {
      id: this.scopes.length,
      name: null,
      nameOff: off, nameLen: len,
      line, column,
      state: OPEN,
      reason: null,
      fxStart: this.fxIdLen.length,
      fxEnd: -1,
      alStart: this.alNameLen.length,
      alEnd: -1,
      snStart: this.snH1.length,
      snEnd: -1,
      unresolved: 0,
      errors: [],
      problems: [],
      problemKeys: new Set(),
      omittedProblems: 0,
      omittedErrors: 0,
      fingerprint: null,
      recordLines: 0,
      completedAtLine: null,
    };
    let cachedName = null;
    Object.defineProperty(scope, 'name', {
      enumerable: true,
      get: () => {
        if (cachedName === null) cachedName = this._str(scope.nameOff, scope.nameLen);
        return cachedName;
      },
      set: (v) => { cachedName = v; },
    });
    this.scopes.push(scope);
    return scope;
  }

  _parseEnd(bytes, s, lineNo) {
    if (!this.current) {
      this._globalError('E_MALFORMED', lineNo, this._col(bytes, s), { what: 'end outside a scenario' });
      return;
    }
    const scope = this.current;
    this.current = null;
    if (scope.state === OPEN) this._closeScope(scope);
  }

  _closeScope(scope) {
    if (scope.state !== OPEN) return;
    scope.fxEnd = this.fxIdLen.length;
    scope.alEnd = this.alNameLen.length;
    scope.snEnd = this.snH1.length;
    if (scope.errors.length > 0) { this._seal(scope, 'contains errors'); return; }
    if (scope.unresolved > 0) { scope.state = CLOSED; return; }
    this._complete(scope, this.lineNo);
  }

  _seal(scope, reason) {
    scope.state = INCOMPLETE;
    scope.reason = reason;
  }

  _complete(scope, atLine) {
    if (scope.state === COMPLETE || scope.state === INCOMPLETE) return;
    scope.state = COMPLETE;
    scope.reason = null;
    scope.completedAtLine = atLine;
    scope.fingerprint = this._fingerprint(scope);
    scope.recordLines = (scope.fxEnd - scope.fxStart) + (scope.alEnd - scope.alStart) +
      (scope.snEnd - scope.snStart);
    this.completeOrder.push(scope.id);
    if (this._onComplete) {
      const summary = this._summary(scope);
      try { this._onComplete(summary); } catch (_e) { /* listeners never break parsing */ }
    }
  }

  _maybeComplete(scope) {
    if (scope.state !== CLOSED) return;
    if (scope.unresolved > 0 || scope.errors.length > 0) return;
    this._complete(scope, this.lineNo);
  }

  // =========================================================================
  // fixture
  // =========================================================================

  _parseFixture(bytes, s, wEnd, end, lineNo) {
    const scope = this.current;
    if (!scope) {
      this._globalError('E_MALFORMED', lineNo, this._col(bytes, s), { what: 'fixture outside a scenario' });
      return;
    }
    const t = skipSpace(bytes, wEnd, end);
    if (t >= end || bytes[t] === 35) {
      this._diag(scope, 'E_MALFORMED', lineNo, this._col(bytes, s), { what: 'fixture id' });
      return;
    }
    const idEnd = tokenEnd(bytes, t, end);
    if (idEnd - t > MAX_NAME_LEN) {
      this._diag(scope, 'E_MALFORMED', lineNo, this._col(bytes, s), { what: 'fixture id too long' });
      return;
    }
    const idCol = this._col(bytes, t);
    const [idOff, idLen] = this._appendCanon(bytes, t, idEnd);

    const known = this.names.getSpan(idOff, idLen);
    if (known >= 0) {
      const kind = this.nameKind.get(known);
      const ref = this.nameRef.get(known);
      const code = kind === KIND_FIXTURE ? 'E_DUP_FIXTURE' : 'E_ALIAS_COLLIDES';
      const priorLine = kind === KIND_FIXTURE ? this._fixtureLine(ref) : this.alLine.get(ref);
      const priorColumn = kind === KIND_FIXTURE ? this._fixtureCol(ref) : this.alCol.get(ref);
      const priorScope = kind === KIND_FIXTURE
        ? this.scopes[this.fxScope.get(ref)].name
        : this.scopes[this.alScope.get(ref)].name;
      const idText = this._str(idOff, idLen); // only on the error path
      this._diag(scope, code, lineNo, idCol, {
        fixtureId: idText, name: idText,
        kind: kind === KIND_FIXTURE ? 'fixture' : 'alias',
        priorScenario: priorScope, priorLine, priorColumn,
      });
      return;
    }

    const namesRow = this.names.insertSpan(idOff, idLen);
    this.nameKind.push(KIND_FIXTURE);
    const row = this.fxIdLen.push(idLen);
    this.nameRef.push(row);
    this.fxIdOff.push(idOff);
    this.fxScope.push(scope.id);
    this.fxFlags.push(0);
    this.fxLine.push(lineNo);
    this.fxCol.push(idCol);
    this.fxPosOff.push(0); this.fxPosLen.push(0);
    this.fxAimOff.push(0); this.fxAimLen.push(0);
    this.fxCh.push(0);
    if (this.retainNoteText) { this.fxTextOff.push(0); this.fxTextLen.push(0); }

    // Fixture id text is resolved lazily by diagnostics only; keeping it as
    // arena offsets avoids one retained string per fixture.
    this._parseFixtureFields(bytes, idEnd, end, lineNo, scope, row, idOff, idLen);
    this._declareName(namesRow, KIND_FIXTURE, row);
  }

  _fixtureLine(row) { return this.fxLine.get(row); }
  _fixtureCol(row) { return this.fxCol.get(row); }

  _parseFixtureFields(bytes, from, end, lineNo, scope, row, idOff, idLen) {
    let i = from;
    while (i < end) {
      i = skipSpace(bytes, i, end);
      if (i >= end || bytes[i] === 35) break;
      const wEnd = tokenEnd(bytes, i, end);
      const fieldCol = this._col(bytes, i);

      // `note:` is special: the rest of the physical line is its content.
      if (this._tokenStartsWith(bytes, i, wEnd, 'note:')) {
        if (this.fxFlags.get(row) & F_NOTE) {
          this._dupField(scope, idOff, idLen, 'note:', lineNo, fieldCol);
          i = end;
          continue;
        }
        let cStart = i + 5;
        while (cStart < end && (bytes[cStart] === 32 || bytes[cStart] === 9)) cStart++;
        if (cStart >= end || bytes[cStart] === 35) {
          // The target text is only needed if the block is never terminated.
          this._beginNote(row, scope, fieldCol, lineNo, idOff, idLen);
          return;
        }
        this._inlineNote(bytes, cStart, end, row, scope);
        i = end;
        continue;
      }

      // Field keys are validated as raw bytes; only diagnostics turn them
      // into text. This keeps the per-line hot path allocation-free.
      let sep = -1;
      for (let k = i; k < wEnd; k++) {
        const b = bytes[k];
        if (b === 61 || b === 58) { sep = k; break; }
      }
      const keyEnd = sep >= 0 ? sep : wEnd;
      const field = this._fieldCode(bytes, i, keyEnd);
      if (field === 0) {
        this._diag(scope, 'E_UNKNOWN_KIND', lineNo, fieldCol,
          { word: Buffer.from(bytes.subarray(i, keyEnd)).toString('utf8'),
            fixtureId: this._str(idOff, idLen) });
        i = wEnd;
        continue;
      }
      let valS;
      let valE;
      if (sep >= 0 && wEnd > sep + 1) {
        valS = sep + 1;
        valE = wEnd;
      } else {
        const v = skipSpace(bytes, sep >= 0 ? wEnd : wEnd, end);
        if (v >= end || bytes[v] === 35) {
          this._diag(scope, 'E_VALUE', lineNo, fieldCol,
            { fixtureId: this._str(idOff, idLen), field: FIELD_NAMES[field], reason: 'missing value' });
          i = end;
          continue;
        }
        valS = v;
        valE = tokenEnd(bytes, v, end);
      }
      i = valE;

      if (field === FIELD_POS || field === FIELD_AIM) {
        this._applyPair(scope, row, idOff, idLen, field, bytes, valS, valE, lineNo, fieldCol);
      } else {
        this._applyChannel(scope, row, idOff, idLen, bytes, valS, valE, lineNo, fieldCol);
      }
    }
  }

  // 1=pos, 2=aim, 3=ch, 0=unknown. `note:` is handled before this.
  _fieldCode(bytes, s, e) {
    const n = e - s;
    if (n === 3) {
      if (bytes[s] === 112 && bytes[s + 1] === 111 && bytes[s + 2] === 115) return FIELD_POS;
      if (bytes[s] === 97 && bytes[s + 1] === 105 && bytes[s + 2] === 109) return FIELD_AIM;
      return 0;
    }
    if (n === 2 && bytes[s] === 99 && bytes[s + 1] === 104) return FIELD_CH;
    return 0;
  }

  _applyPair(scope, row, idOff, idLen, field, bytes, s, e, lineNo, col) {
    const mask = field === FIELD_POS ? F_POS : F_AIM;
    const name = FIELD_NAMES[field];
    if (this.fxFlags.get(row) & mask) { this._dupField(scope, idOff, idLen, name, lineNo, col); return; }
    const reason = this._checkPair(bytes, s, e);
    if (reason) {
      this._diag(scope, 'E_VALUE', lineNo, col, { fixtureId: this._str(idOff, idLen), field: name, reason });
      return;
    }
    const [off, len] = this._appendCanon(bytes, s, e);
    if (field === FIELD_POS) { this.fxPosOff.set(row, off); this.fxPosLen.set(row, len); }
    else { this.fxAimOff.set(row, off); this.fxAimLen.set(row, len); }
    this.fxFlags.set(row, this.fxFlags.get(row) | mask);
  }

  _applyChannel(scope, row, idOff, idLen, bytes, s, e, lineNo, col) {
    if (this.fxFlags.get(row) & F_CH) { this._dupField(scope, idOff, idLen, 'ch', lineNo, col); return; }
    const ch = this._checkChannel(bytes, s, e);
    if (ch < 0) {
      this._diag(scope, 'E_VALUE', lineNo, col,
        { fixtureId: this._str(idOff, idLen), field: 'ch', reason: 'expected a channel number' });
      return;
    }
    this.fxCh.set(row, ch);
    this.fxFlags.set(row, this.fxFlags.get(row) | F_CH);
  }

  _dupField(scope, idOff, idLen, field, lineNo, col) {
    this._diag(scope, 'E_DUP_FIELD', lineNo, col, { fixtureId: this._str(idOff, idLen), field });
  }

  // Validate an `x,y` or `x,y,z` coordinate span. Returns a failure reason
  // string, or null when the span is valid.
  _checkPair(bytes, s, e) {
    if (e - s > 128) return 'coordinate too long';
    let parts = 0;
    let i = s;
    for (;;) {
      if (i < e && (bytes[i] === 45 || bytes[i] === 43)) i++; // sign
      let digits = 0;
      while (i < e && bytes[i] >= 48 && bytes[i] <= 57) { i++; digits++; }
      if (i < e && bytes[i] === 46) {
        i++;
        while (i < e && bytes[i] >= 48 && bytes[i] <= 57) { i++; digits++; }
      }
      if (digits === 0) return 'expected "x,y"';
      if (i < e && (bytes[i] === 101 || bytes[i] === 69)) { // exponent
        i++;
        if (i < e && (bytes[i] === 45 || bytes[i] === 43)) i++;
        let expDigits = 0;
        while (i < e && bytes[i] >= 48 && bytes[i] <= 57) { i++; expDigits++; }
        if (expDigits === 0) return 'expected "x,y"';
      }
      parts++;
      if (i >= e) break;
      const sep = bytes[i];
      if (sep !== 44 && sep !== 47 && sep !== 58) return 'expected "x,y"';
      i++;
      if (i >= e) return 'expected "x,y"';
    }
    if (parts < 2 || parts > 3) return 'expected "x,y"';
    return null;
  }

  // Parse a non-negative decimal channel number. Returns -1 when invalid.
  _checkChannel(bytes, s, e) {
    if (e - s === 0 || e - s > 10) return -1;
    if (e - s > 1 && bytes[s] === 48) return -1; // no leading zeros
    let v = 0;
    for (let i = s; i < e; i++) {
      const d = bytes[i] - 48;
      if (d < 0 || d > 9) return -1;
      v = v * 10 + d;
    }
    return v;
  }

  // =========================================================================
  // ref
  // =========================================================================

  _parseRef(bytes, s, wEnd, end, lineNo) {
    const scope = this.current;
    if (!scope) {
      this._globalError('E_MALFORMED', lineNo, this._col(bytes, s), { what: 'ref outside a scenario' });
      return;
    }
    const t = skipSpace(bytes, wEnd, end);
    if (t >= end || bytes[t] === 35) {
      this._diag(scope, 'E_MALFORMED', lineNo, this._col(bytes, s), { what: 'alias name' });
      return;
    }
    const nameEnd = tokenEnd(bytes, t, end);
    if (nameEnd - t > MAX_NAME_LEN) {
      this._diag(scope, 'E_MALFORMED', lineNo, this._col(bytes, s), { what: 'alias name too long' });
      return;
    }
    const nameCol = this._col(bytes, t);
    const [nameOff, nameLen] = this._appendCanon(bytes, t, nameEnd);
    const nameText = this._str(nameOff, nameLen);

    let i = skipSpace(bytes, nameEnd, end);
    if (i < end) {
      const aEnd = tokenEnd(bytes, i, end);
      if (this._tokenEquals(bytes, i, aEnd, '->') || this._tokenEquals(bytes, i, aEnd, '=>')) {
        i = skipSpace(bytes, aEnd, end);
      }
    }
    if (i >= end || bytes[i] === 35) {
      this._diag(scope, 'E_MALFORMED', lineNo, this._col(bytes, s), { what: 'alias target' });
      return;
    }
    const tEnd = tokenEnd(bytes, i, end);
    if (tEnd - i > MAX_NAME_LEN) {
      this._diag(scope, 'E_MALFORMED', lineNo, this._col(bytes, s), { what: 'alias target too long' });
      return;
    }
    const targetCol = this._col(bytes, i);
    const [tgtOff, tgtLen] = this._appendCanon(bytes, i, tEnd);
    const targetText = this._str(tgtOff, tgtLen);

    const known = this.names.getSpan(nameOff, nameLen);
    if (known >= 0) {
      const kind = this.nameKind.get(known);
      const ref = this.nameRef.get(known);
      const code = kind === KIND_ALIAS ? 'E_DUP_ALIAS' : 'E_ALIAS_COLLIDES';
      const priorLine = kind === KIND_ALIAS ? this.alLine.get(ref) : this._fixtureLine(ref);
      const priorColumn = kind === KIND_ALIAS ? this.alCol.get(ref) : this._fixtureCol(ref);
      const priorScope = kind === KIND_ALIAS
        ? this.scopes[this.alScope.get(ref)].name
        : this.scopes[this.fxScope.get(ref)].name;
      this._diag(scope, code, lineNo, nameCol, {
        name: nameText, target: targetText, kind: kind === KIND_ALIAS ? 'alias' : 'fixture',
        priorScenario: priorScope, priorLine, priorColumn,
      });
      return;
    }

    const namesRow = this.names.insertSpan(nameOff, nameLen);
    this.nameKind.push(KIND_ALIAS);
    const row = this.alNameLen.push(nameLen);
    this.nameRef.push(row);
    this.alNameOff.push(nameOff);
    this.alTargetOff.push(tgtOff);
    this.alTargetLen.push(tgtLen);
    this.alScope.push(scope.id);
    this.alLine.push(lineNo);
    this.alCol.push(nameCol);
    this.alState.push(UNRESOLVED);
    this.alResolved.push(0);
    this.alDepHead.push(0);
    this.alLink.push(0);
    scope.unresolved++;

    const tKnown = this.names.getSpan(tgtOff, tgtLen);
    if (tKnown >= 0) {
      this._attachTarget(row, this.nameKind.get(tKnown), this.nameRef.get(tKnown));
    } else {
      const prow = this.pending.getSpan(tgtOff, tgtLen);
      const newProw = prow >= 0 ? prow : this.pending.insertSpan(tgtOff, tgtLen);
      if (prow < 0) this.pendHead.push(0);
      this.alLink.set(row, this.pendHead.get(newProw));
      this.pendHead.set(newProw, row + 1);
    }

    void targetCol;
    this._declareName(namesRow, KIND_ALIAS, row);
  }

  // Wire alias `row` to an already-declared target. Fixtures resolve
  // immediately; unresolved aliases join the target's dependent list.
  _attachTarget(row, targetKind, targetRef) {
    if (this.alState.get(row) !== UNRESOLVED) return;
    if (targetKind === KIND_FIXTURE) {
      this._resolveAlias(row, targetRef);
      return;
    }
    const up = targetRef;
    this.alLink.set(row, this.alDepHead.get(up));
    this.alDepHead.set(up, row + 1);
    if (this.alState.get(up) === RESOLVED) {
      this._resolveAlias(row, this.alResolved.get(up) - 1);
    }
  }

  // =========================================================================
  // notes
  // =========================================================================

  _parseScenarioNote(bytes, s, wEnd, end, lineNo) {
    const scope = this.current;
    if (!scope) {
      this._globalError('E_MALFORMED', lineNo, this._col(bytes, s), { what: 'note outside a scenario' });
      return;
    }
    let cStart = s + 5;
    while (cStart < end && (bytes[cStart] === 32 || bytes[cStart] === 9)) cStart++;
    if (cStart >= end || bytes[cStart] === 35) {
      this._beginNote(-1, scope, this._col(bytes, s), lineNo, -1, 0);
    } else {
      this._inlineNote(bytes, cStart, end, -1, scope);
    }
  }

  _beginNote(fixtureRow, scope, col, lineNo, targetOff, targetLen) {
    this.note = {
      fixtureRow,
      scope,
      openerLine: lineNo,
      openerCol: col,
      targetOff,
      targetLen,
      hash: null,
      lines: 0,
      textStart: this.retainNoteText ? this.arena.length : 0,
      textLines: 0,
    };
  }

  _noteLine(bytes) {
    const n = this.note;
    if (n.hash === null) n.hash = crypto.createHash('sha256');
    n.hash.update(String(bytes.length) + ':');
    n.hash.update(bytes);
    n.hash.update('\n');
    n.lines++;
    if (this.retainNoteText) {
      if (n.textLines > 0) this.arena.appendByte(10);
      this.arena.append(bytes, 0, bytes.length);
      n.textLines++;
    }
  }

  _finishNote() {
    const n = this.note;
    this.note = null;
    const digest = n.hash ? n.hash.digest() : Buffer.alloc(32);
    const h1 = digest.readUInt32LE(0);
    const h2 = digest.readUInt32LE(4);
    const textLen = this.retainNoteText
      ? (n.textLines > 0 ? this.arena.length - n.textStart : 0) : 0;
    if (n.fixtureRow >= 0) {
      this.noteSigs.set(n.fixtureRow, [h1, h2, n.lines]);
      this.fxFlags.set(n.fixtureRow, this.fxFlags.get(n.fixtureRow) | F_NOTE);
      if (this.retainNoteText) {
        this.fxTextOff.set(n.fixtureRow, n.textStart);
        this.fxTextLen.set(n.fixtureRow, textLen);
      }
    } else {
      this.snH1.push(h1); this.snH2.push(h2); this.snLines.push(n.lines);
      if (this.retainNoteText) { this.snOff.push(n.textStart); this.snLen.push(textLen); }
    }
  }

  _inlineNote(bytes, s, e, fixtureRow, scope) {
    let trimmed = e;
    while (trimmed > s && (bytes[trimmed - 1] === 32 || bytes[trimmed - 1] === 9)) trimmed--;
    const h = crypto.createHash('sha256');
    h.update(String(trimmed - s) + ':');
    h.update(bytes.subarray(s, trimmed));
    h.update('\n');
    const digest = h.digest();
    const h1 = digest.readUInt32LE(0);
    const h2 = digest.readUInt32LE(4);
    const textOff = this.retainNoteText ? this.arena.append(bytes, s, trimmed) : 0;
    const textLen = this.retainNoteText ? trimmed - s : 0;
    if (fixtureRow >= 0) {
      this.noteSigs.set(fixtureRow, [h1, h2, 1]);
      this.fxFlags.set(fixtureRow, this.fxFlags.get(fixtureRow) | F_NOTE);
      if (this.retainNoteText) {
        this.fxTextOff.set(fixtureRow, textOff);
        this.fxTextLen.set(fixtureRow, textLen);
      }
    } else {
      this.snH1.push(h1); this.snH2.push(h2); this.snLines.push(1);
      if (this.retainNoteText) { this.snOff.push(textOff); this.snLen.push(textLen); }
    }
    void scope;
  }

  _unterminatedNote() {
    const n = this.note;
    this.note = null;
    const target = n.targetOff === undefined || n.targetOff < 0
      ? n.scope.name : this._str(n.targetOff, n.targetLen);
    this._diag(n.scope, 'E_UNTERMINATED_NOTE', n.openerLine, n.openerCol,
      { target, scenario: n.scope.name });
  }

  // =========================================================================
  // declaration wake-up and resolution
  // =========================================================================

  _declareName(namesRow, kind, refRow) {
    const nameOff = this.names.off[namesRow];
    const nameLen = this.names.len[namesRow];
    const prow = this.pending.getSpan(nameOff, nameLen);
    if (prow < 0) return;
    let node = this.pendHead.get(prow);
    this.pendHead.set(prow, 0);
    while (node !== 0) {
      const row = node - 1;
      const next = this.alLink.get(row);
      this.alLink.set(row, 0);
      if (this.alState.get(row) === UNRESOLVED) {
        this._attachTarget(row, kind, refRow);
      }
      node = next;
    }
  }

  // Resolve alias `row` and everything depending on it to fixture `fixtureRow`.
  // Iterative: dependency chains may be arbitrarily long.
  _resolveAlias(row, fixtureRow) {
    if (this.alState.get(row) !== UNRESOLVED) return;
    const stack = [row];
    while (stack.length) {
      const a = stack.pop();
      if (this.alState.get(a) !== UNRESOLVED) continue;
      this.alState.set(a, RESOLVED);
      this.alResolved.set(a, fixtureRow + 1);
      const scope = this.scopes[this.alScope.get(a)];
      if (scope.unresolved > 0) scope.unresolved--;
      this._maybeComplete(scope);
      let dep = this.alDepHead.get(a);
      this.alDepHead.set(a, 0);
      while (dep !== 0) {
        const d = dep - 1;
        const next = this.alLink.get(d);
        this.alLink.set(d, 0);
        if (this.alState.get(d) === UNRESOLVED) stack.push(d);
        dep = next;
      }
    }
  }

  // =========================================================================
  // end of input: classify missing references and cycles
  // =========================================================================

  _finalizeAtEof() {
    const n = this.alNameLen.length;
    // colour: 0 = not yet visited, 1 = on current DFS path, 2 = settled.
    const color = new U8Vec(1);
    for (let k = 0; k < n; k++) color.push(0);

    const targetOf = (row) => {
      const nrow = this.names.getSpan(this.alTargetOff.get(row), this.alTargetLen.get(row));
      if (nrow < 0) return -1;                                 // undeclared name
      if (this.nameKind.get(nrow) === KIND_FIXTURE) return -2; // fixture
      return this.nameRef.get(nrow);                           // alias row
    };

    // Walk each not-yet-settled unresolved alias once, using the classic
    // three-colour DFS. A walk ends at an undeclared name (MISSING), a cycle
    // back onto the current path (CYCLE), or an already-settled node whose
    // classification is inherited.
    for (let a = 0; a < n; a++) {
      if (color.get(a) !== 0) continue;
      if (this.alState.get(a) !== UNRESOLVED) { color.set(a, 2); continue; }
      const path = [];
      const pos = new Map();
      let cur = a;
      let verdict = null;
      let inherit = -1;
      let cycleStart = -1;
      for (;;) {
        if (color.get(cur) === 1) { verdict = 'cycle'; cycleStart = pos.get(cur); break; }
        if (color.get(cur) === 2) { verdict = 'inherit'; inherit = cur; break; }
        color.set(cur, 1);
        pos.set(cur, path.length);
        path.push(cur);
        const up = targetOf(cur);
        if (up === -1) { verdict = 'missing'; break; }
        if (up === -2) { verdict = 'resolved'; break; }
        cur = up;
      }
      for (const node of path) color.set(node, 2);

      for (const node of path) {
        if (verdict === 'missing') this.alState.set(node, MISSING);
        else if (verdict === 'cycle') this.alState.set(node, CYCLE);
        else if (verdict === 'inherit') this.alState.set(node, this.alState.get(inherit));
        // 'resolved' cannot occur: the live pass resolves dependents of any
        // alias the moment it resolves, so a fixture-reachable alias is never
        // left UNRESOLVED.
      }
      this._cycleEntry = this._cycleEntry || new Map();
      if (verdict === 'cycle') {
        // Every node on the walk — cycle members and the lead-in that brought
        // us here — is anchored to the same canonical cycle entry, so the
        // reported loop is identical for all of them.
        const entry = path[cycleStart];
        for (const node of path) this._cycleEntry.set(node, entry);
      } else if (verdict === 'inherit' && this.alState.get(inherit) === CYCLE) {
        // The chain led into an already-settled cycle: carry its canonical
        // entry back along the lead-in so every stored path stays canonical.
        const entry = this._cycleEntry.get(inherit);
        if (entry !== undefined) for (const node of path) this._cycleEntry.set(node, entry);
      }
    }

    // One problem per unresolved alias, owned by its declaring scenario, so
    // every scenario exposes its own concrete locations even when a cycle or
    // a shared missing name spans several sections.
    for (let a = 0; a < n; a++) {
      const state = this.alState.get(a);
      if (state !== MISSING && state !== CYCLE) continue;
      const scope = this.scopes[this.alScope.get(a)];
      const alias = aliasName(this, a);
      if (state === MISSING) {
        this._addProblem(scope, 'E_MISSING_REF', this.alLine.get(a), this.alCol.get(a), {
          alias, target: this._str(this.alTargetOff.get(a), this.alTargetLen.get(a)),
        });
      } else {
        const entry = this._cycleEntry ? this._cycleEntry.get(a) : -1;
        this._addProblem(scope, 'E_CYCLE', this.alLine.get(a), this.alCol.get(a), {
          alias, path: this._cyclePathFrom(a, entry),
        });
      }
    }

    // Finalise every scenario that never completed.
    for (const scope of this.scopes) {
      if (scope.state === OPEN) {
        if (scope.fxEnd < 0) scope.fxEnd = this.fxIdLen.length;
        if (scope.alEnd < 0) scope.alEnd = this.alNameLen.length;
        if (scope.snEnd < 0) scope.snEnd = this.snH1.length;
        this._closeScope(scope);
      }
      if (scope.state === CLOSED) {
        const missing = scope.unresolved > 0;
        this._seal(scope, missing ? 'unresolved references' : 'contains errors');
      }
    }
  }

  // Canonical readable path for a cycle: start at its entry node and walk
  // Readable path for an alias that cannot resolve because of a cycle.
  //   * A node on the cycle reports the full canonical loop, e.g. a -> b -> a.
  //   * A node that leads into the cycle reports its route followed by the
  //     loop, e.g. x -> a -> b -> a.
  // Every member of the same cycle therefore reports an identical path; the
  // member's own line/column says where it was declared.
  _cyclePathFrom(startRow, entryRow) {
    const entry = entryRow >= 0 ? entryRow : startRow;
    // Canonical loop starting at the entry.
    const loop = [];
    const inLoop = new Set();
    let cur = entry;
    while (cur >= 0 && !inLoop.has(cur)) {
      inLoop.add(cur);
      loop.push(aliasName(this, cur));
      const nrow = this.names.getSpan(this.alTargetOff.get(cur), this.alTargetLen.get(cur));
      if (nrow < 0 || this.nameKind.get(nrow) === KIND_FIXTURE) break;
      cur = this.nameRef.get(nrow);
      if (cur === entry) break;
    }
    loop.push(aliasName(this, entry));
    if (inLoop.has(startRow)) return loop;

    // Lead-in: walk from the starting alias to the entry, then the loop.
    const prefix = [];
    const seen = new Set();
    cur = startRow;
    while (cur >= 0 && cur !== entry && !seen.has(cur)) {
      seen.add(cur);
      prefix.push(aliasName(this, cur));
      const nrow = this.names.getSpan(this.alTargetOff.get(cur), this.alTargetLen.get(cur));
      if (nrow < 0 || this.nameKind.get(nrow) === KIND_FIXTURE) break;
      cur = this.nameRef.get(nrow);
    }
    return prefix.length ? prefix.concat(loop) : loop;
  }

  // =========================================================================
  // fingerprint
  // =========================================================================

  // Fingerprint over this scenario's records, hashing arena spans in place.
  // String concat is limited to the small integer fields; names are fed as
  // bytes straight from the arena blocks.
  _fingerprint(scope) {
    const h = crypto.createHash('sha256');
    // Sync writes only: hash.update never back-pressures.
    h.update('S'); h.update(String(scope.nameLen)); this.arena.updateHash(h, scope.nameOff, scope.nameLen);
    for (let r = scope.fxStart; r < scope.fxEnd; r++) {
      const idOff = this.fxIdOff.get(r);
      const idLen = this.fxIdLen.get(r);
      const flags = this.fxFlags.get(r);
      h.update('F'); h.update(String(idLen)); this.arena.updateHash(h, idOff, idLen);
      h.update(',' + flags);
      if (flags & F_POS) {
        const off = this.fxPosOff.get(r); const len = this.fxPosLen.get(r);
        h.update('p'); h.update(String(len)); this.arena.updateHash(h, off, len);
      }
      if (flags & F_AIM) {
        const off = this.fxAimOff.get(r); const len = this.fxAimLen.get(r);
        h.update('a'); h.update(String(len)); this.arena.updateHash(h, off, len);
      }
      if (flags & F_CH) h.update('c' + this.fxCh.get(r));
      if (flags & F_NOTE) {
        const sig = this.noteSigs.get(r);
        h.update('n' + sig[2] + ':' + sig[0] + ':' + sig[1]);
      }
      h.update(';');
    }
    for (let r = scope.alStart; r < scope.alEnd; r++) {
      const nOff = this.alNameOff.get(r); const nLen = this.alNameLen.get(r);
      h.update('A'); h.update(String(nLen)); this.arena.updateHash(h, nOff, nLen);
      const fx = this.alResolved.get(r) - 1;
      if (fx >= 0) {
        const idOff = this.fxIdOff.get(fx); const idLen = this.fxIdLen.get(fx);
        h.update('='); h.update(String(idLen)); this.arena.updateHash(h, idOff, idLen);
      }
      h.update(';');
    }
    for (let r = scope.snStart; r < scope.snEnd; r++) {
      h.update('N' + this.snLines.get(r) + ':' + this.snH1.get(r) + ':' + this.snH2.get(r) + ';');
    }
    return h.digest('hex');
  }

  // =========================================================================
  // summaries / access
  // =========================================================================

  _summary(scope) {
    return {
      name: scope.name,
      state: 'complete',
      fingerprint: scope.fingerprint,
      lines: scope.recordLines,
      fixtures: scope.fxEnd - scope.fxStart,
      aliases: scope.alEnd - scope.alStart,
      declared: { line: scope.line, column: scope.column },
    };
  }

  // Follow an alias by its canonical target names (works even when the alias
  // itself failed to resolve, e.g. missing/cycle). `row` is an alias row.
  chainNames(row) {
    const chain = [];
    const seen = new Set();
    let cur = row;
    while (cur >= 0 && !seen.has(cur)) {
      seen.add(cur);
      chain.push(aliasName(this, cur));
      const nrow = this.names.getSpan(this.alTargetOff.get(cur), this.alTargetLen.get(cur));
      if (nrow < 0) { chain.push(this._str(this.alTargetOff.get(cur), this.alTargetLen.get(cur))); break; }
      if (this.nameKind.get(nrow) === KIND_FIXTURE) { chain.push(this._str(this.fxIdOff.get(this.nameRef.get(nrow)), this.fxIdLen.get(this.nameRef.get(nrow)))); break; }
      cur = this.nameRef.get(nrow);
    }
    return chain;
  }

  // Rows of all alias declarations with a given text in an optional scenario.
  aliasRows(name, scenarioName) {
    const out = [];
    for (let r = 0; r < this.alNameLen.length; r++) {
      if (this._str(this.alNameOff.get(r), this.alNameLen.get(r)) !== name) continue;
      if (scenarioName !== undefined && this.scopes[this.alScope.get(r)].name !== scenarioName) continue;
      out.push(r);
    }
    return out;
  }

  fixtureRowByText(name, scenarioName) {
    const enc = Buffer.from(name, 'utf8');
    for (let r = 0; r < this.fxIdLen.length; r++) {
      const len = this.fxIdLen.get(r);
      if (len !== enc.length) continue;
      if (!this.arena.equals(this.fxIdOff.get(r), len, enc, 0)) continue;
      if (scenarioName !== undefined && this.scopes[this.fxScope.get(r)].name !== scenarioName) continue;
      return r;
    }
    return -1;
  }

  _scopeByName(name) {
    const enc = Buffer.from(name, 'utf8');
    const row = this.scopeIndex.get(enc, 0, enc.length);
    return row >= 0 ? this.scopes[row] : null;
  }

  // =========================================================================
  // diagnostics
  // =========================================================================

  _error(scope, code, line, column, extra) {
    if (!scope) return this._globalError(code, line, column, extra);
    if (scope.errors.length >= MAX_PROBLEMS) {
      scope.omittedErrors++;
      return null;
    }
    const d = Object.assign({ code, scenario: scope.name, line, column }, extra);
    scope.errors.push(d);
    return d;
  }

  _diag(scope, code, line, column, extra) {
    const d = this._error(scope, code, line, column, extra);
    this._problem(scope, d);
    return d;
  }

  _globalError(code, line, column, extra) {
    if (this.diagnostics.length >= MAX_DIAGNOSTICS) { this.omittedDiagnostics++; return null; }
    const d = Object.assign({ code, scenario: null, line, column }, extra);
    this.diagnostics.push(d);
    return d;
  }

  _problem(scope, d) {
    if (!d || !scope) return;
    const key = d.code + '|' + d.line + '|' + d.column + '|' + (d.name || '') +
      '|' + (d.fixtureId || '') + '|' + (d.path ? d.path.join('>') : '');
    if (scope.problemKeys.has(key)) return;
    if (scope.problems.length >= MAX_PROBLEMS) { scope.omittedProblems++; return; }
    scope.problemKeys.add(key);
    scope.problems.push(d);
  }

  _addProblem(scope, code, line, column, extra) {
    if (!scope) return;
    this._problem(scope, Object.assign({ code, scenario: scope.name, line, column }, extra));
  }

}

function emitMissing(scope, node, parser, viaCycleOf) {
  const target = parser._str(parser.alTargetOff.get(node), parser.alTargetLen.get(node));
  const extra = {
    alias: parser._str(parser.alNameOff.get(node), parser.alNameLen.get(node)),
    target,
  };
  if (viaCycleOf) extra.dependsOnCycleIn = viaCycleOf;
  parser._addProblem(scope, 'E_MISSING_REF', parser.alLine.get(node), parser.alCol.get(node), extra);
}

function emitCycle(scope, path, cycleStart, fromIdx, parser) {
  const names = [];
  for (let k = fromIdx; k < path.length; k++) names.push(aliasName(parser, path[k]));
  const entry = aliasName(parser, path[cycleStart]);
  names.push(entry);
  const node = path[fromIdx];
  parser._addProblem(scope, 'E_CYCLE', parser.alLine.get(node), parser.alCol.get(node), {
    alias: aliasName(parser, node), path: names,
  });
}

function aliasName(parser, row) {
  return parser._str(parser.alNameOff.get(row), parser.alNameLen.get(row));
}

module.exports = { LayoutParser };
