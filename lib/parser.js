// lib/parser.js
//
// Streaming parser/organizer for stage rehearsal records.
//
// Wire format (UTF-8 byte stream, records terminated by '\n'):
//   \x01 CUE <id>          -> fired cue (control prefix SOH)
//   \x02 CANCEL <id>       -> canceled cue (control prefix STX)
//   \x03 SCENE <name>      -> stage transition (control prefix ETX)
//   anything else          -> plain note; cue-looking text inside notes,
//                             including embedded control bytes, is reference
//                             text only and can never trigger a cue.
// Lines may contain SGR color escapes (ESC [ params m). Valid escapes are
// reported as separate 'ansi' events and stripped from the text.
//
// Design notes mapping to the requirements:
//   - push() takes arbitrary Buffer chunks; records may be cut at ANY byte
//     boundary, including inside '\r\n', inside SGR escapes and inside
//     multi-byte UTF-8 sequences (TextDecoder is used in streaming mode).
//   - Only fully newline-terminated records emit events, so a canceled cue
//     can never "come alive" from later partial bytes, and scene transitions
//     are emitted only for complete records.
//   - All events carry absolute byte offsets; ordering follows stream order.
//   - flush() reports an unterminated tail as an 'incomplete' event without
//     losing anything already emitted. Unparseable lines become 'invalid'
//     events and parsing resynchronizes at the next newline.
//   - Memory is bounded: at most one record is buffered, capped at
//     maxRecordBytes (default 8 MiB); oversized records are skipped to the
//     next newline instead of growing without limit.

const SOH = 0x01;
const STX = 0x02;
const ETX = 0x03;
const LF = 0x0a;
const CR = 0x0d;
const ESC = 0x1b;

const DEFAULT_MAX_RECORD_BYTES = 8 * 1024 * 1024; // 8 MiB

const decoder = () => new TextDecoder('utf-8', { fatal: false });

export class RehearsalParser {
  /**
   * @param {object} [opts]
   * @param {number} [opts.maxRecordBytes] cap for a single buffered record.
   */
  constructor(opts = {}) {
    this.maxRecordBytes = opts.maxRecordBytes ?? DEFAULT_MAX_RECORD_BYTES;

    // Growable byte buffer holding the current unterminated record.
    this._buf = Buffer.allocUnsafe(1024);
    this._len = 0;

    // Absolute byte offset (in the whole input stream) at which the buffered
    // record starts.
    this._start = 0;
    // Absolute byte offset of the next input byte.
    this._pos = 0;

    // True while skipping the remainder of an oversized record.
    this._dropping = false;
    this._dropStart = 0;

    this._decoder = decoder();
    this._activeCue = null;
  }

  /** The cue id most recently fired and not yet superseded/canceled. */
  get activeCue() {
    return this._activeCue;
  }

  /**
   * Feed one chunk. Always pass Buffers; strings are encoded as UTF-8.
   * @param {Buffer|string} chunk
   * @returns {Array<object>} events in stream order.
   */
  push(chunk) {
    if (chunk == null || chunk.length === 0) return [];
    const data = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8');
    const events = [];

    let i = 0;
    const end = data.length;

    while (i < end) {
      if (this._dropping) {
        const nl = data.indexOf(LF, i);
        if (nl === -1) {
          this._pos += end - i;
          i = end;
          break;
        }
        const skipLen = this._pos + (nl - i) - this._dropStart;
        events.push({
          type: 'invalid',
          reason: 'record-too-long',
          offset: this._dropStart,
          length: skipLen,
          message: `record exceeds ${this.maxRecordBytes} bytes; skipped to next newline`,
        });
        this._pos += nl - i + 1;
        i = nl + 1;
        this._dropping = false;
        this._len = 0;
        this._start = this._pos;
        continue;
      }

      const nl = data.indexOf(LF, i);
      const take = nl === -1 ? end - i : nl - i;

      if (this._len + take > this.maxRecordBytes) {
        // Record overflows the cap: drop it (plus any further bytes) until a
        // newline is found, then resynchronize.
        this._dropping = true;
        this._dropStart = this._start;
        this._len = 0;
        continue; // re-enter loop in dropping mode at the same i
      }

      this._ensureCapacity(this._len + take);
      data.copy(this._buf, this._len, i, i + take);
      this._len += take;
      this._pos += take;
      i += take;

      if (nl !== -1) {
        const recordStart = this._start;
        const recordBytes = this._len;
        const line = this._buf.subarray(0, this._len);
        this._len = 0;
        this._pos += 1; // consume '\n'
        i = nl + 1;
        this._start = this._pos;
        this._emitLine(line, recordStart, recordBytes, events);
      }
    }

    return events;
  }

  /**
   * Signal end of input. An unterminated tail (or an oversized record still
   * being skipped) is reported; previously emitted events stay valid.
   * @returns {Array<object>}
   */
  flush() {
    const events = [];
    if (this._dropping) {
      events.push({
        type: 'invalid',
        reason: 'record-too-long',
        offset: this._dropStart,
        length: this._pos - this._dropStart,
        message: `record exceeds ${this.maxRecordBytes} bytes; stream ended before newline`,
      });
      this._dropping = false;
      this._len = 0;
      return events;
    }
    if (this._len > 0) {
      events.push({
        type: 'incomplete',
        reason: 'unterminated-record',
        offset: this._start,
        length: this._len,
        text: this._decoder.decode(this._buf.subarray(0, this._len)),
        message: 'input ended without a terminating newline',
      });
      this._len = 0;
    }
    return events;
  }

  _ensureCapacity(needed) {
    if (needed <= this._buf.length) return;
    let cap = this._buf.length;
    while (cap < needed) cap *= 2;
    const grown = Buffer.allocUnsafe(cap);
    this._buf.copy(grown, 0, 0, this._len);
    this._buf = grown;
  }

  _emitLine(lineBuf, lineStart, recordBytes, events) {
    // Strip a trailing CR so '\r\n' terminators are handled even when the
    // CR and LF arrive in different chunks.
    let bodyEnd = lineBuf.length;
    let hadCR = false;
    if (bodyEnd > 0 && lineBuf[bodyEnd - 1] === CR) {
      bodyEnd -= 1;
      hadCR = true;
    }
    const body = lineBuf.subarray(0, bodyEnd);

    // Walk the body: pull out complete SGR escapes, reject any other /
    // broken escape sequence. All offsets are absolute stream bytes.
    const clean = [];
    const ansiEvents = [];
    let k = 0;
    let badAnsi = false;

    while (k < body.length) {
      const b = body[k];
      if (b !== ESC) {
        clean.push(b);
        k += 1;
        continue;
      }

      const escStart = k;
      // Need at least ESC '['
      if (k + 1 >= body.length || body[k + 1] !== 0x5b /* '[' */) {
        badAnsi = true;
        k += 1;
        continue;
      }

      // Scan parameter/intermediate bytes (0x30..0x3f) then a final byte
      // (0x40..0x7e). Only 'm' (SGR) is recognized.
      let p = k + 2;
      while (p < body.length && body[p] >= 0x30 && body[p] <= 0x3f) p += 1;
      if (p >= body.length || body[p] < 0x40 || body[p] > 0x7e) {
        // Unterminated or malformed CSI before end of record.
        badAnsi = true;
        k = p >= body.length ? p : p + 1;
        continue;
      }

      const finalByte = body[p];
      if (finalByte !== 0x6d /* 'm' */) {
        // Complete but unsupported escape (e.g. CSI K): malformed for this
        // protocol; keep the raw bytes and resync after the sequence.
        badAnsi = true;
        k = p + 1;
        continue;
      }

      const paramBytes = body.subarray(k + 2, p);
      const params = parseSgrParams(paramBytes);
      ansiEvents.push({
        type: 'ansi',
        offset: lineStart + escStart,
        length: p - escStart + 1,
        params,
      });
      k = p + 1;
    }

    const cleanBuf = Buffer.from(clean);
    const text = this._decoder.decode(cleanBuf);

    if (badAnsi) {
      // Keep the raw (decoded) text for diagnostics; no typed record event.
      ansiEvents.sort((a, b) => a.offset - b.offset);
      events.push(...ansiEvents);
      events.push({
        type: 'invalid',
        reason: 'bad-ansi',
        offset: lineStart,
        length: recordBytes,
        text,
        message: 'line contains a malformed or unsupported ANSI sequence',
      });
      return;
    }

    if (cleanBuf.length === 0) {
      // Empty line (or a line that contained only color codes): the color
      // switches themselves are still reported.
      ansiEvents.sort((a, b) => a.offset - b.offset);
      events.push(...ansiEvents);
      return;
    }

    // A line is a control record ONLY when its first VISIBLE byte is the
    // control byte AND the whole stripped line matches the record grammar.
    // Color escapes are formatting only, so classification runs on the
    // cleaned bytes. A control byte embedded anywhere else (e.g. inside a
    // note quoting a cue) leaves the line a plain note and can never fire.
    const first = cleanBuf.length > 0 ? cleanBuf[0] : -1;
    if (first === SOH) {
      const m = /^\x01CUE[ \t]+([^\s]+)$/.exec(text);
      if (!m) {
        events.push(invalidRecord('bad-cue', lineStart, recordBytes, text, 'malformed cue record'));
        return;
      }
      const id = m[1];
      this._activeCue = id;
      events.push({ type: 'cue', offset: lineStart, length: recordBytes, cue: id, text });
      pushAnsi(events, ansiEvents);
      return;
    }

    if (first === STX) {
      const m = /^\x02CANCEL[ \t]+([^\s]+)$/.exec(text);
      if (!m) {
        events.push(invalidRecord('bad-cancel', lineStart, recordBytes, text, 'malformed cancel record'));
        return;
      }
      const id = m[1];
      if (this._activeCue === id) this._activeCue = null;
      events.push({ type: 'cancel', offset: lineStart, length: recordBytes, cue: id, text });
      pushAnsi(events, ansiEvents);
      return;
    }

    if (first === ETX) {
      const m = /^\x03SCENE[ \t]+(\S.*)$/.exec(text);
      if (!m) {
        events.push(invalidRecord('bad-scene', lineStart, recordBytes, text, 'malformed scene record'));
        return;
      }
      const name = m[1].replace(/\s+$/,'');
      this._activeCue = null;
      events.push({ type: 'scene', offset: lineStart, length: recordBytes, scene: name, text });
      pushAnsi(events, ansiEvents);
      return;
    }

    // Plain note. Any cue-looking or control-looking content inside is
    // reference text and is preserved verbatim; it never fires a cue.
    events.push({ type: 'note', offset: lineStart, length: recordBytes, text });
    pushAnsi(events, ansiEvents);
  }
}

function pushAnsi(events, ansiEvents) {
  ansiEvents.sort((a, b) => a.offset - b.offset);
  events.push(...ansiEvents);
}

function invalidRecord(reason, offset, length, text, message) {
  return { type: 'invalid', reason, offset, length, text, message };
}

/**
 * Parse the parameter bytes of an SGR sequence, e.g. '1;31' -> [1, 31].
 * An empty parameter string means a single reset code 0.
 */
function parseSgrParams(paramBytes) {
  const str = paramBytes.toString('ascii');
  if (str.length === 0) return [0];
  const out = [];
  for (const part of str.split(';')) {
    if (part === '') {
      out.push(0);
      continue;
    }
    const n = Number(part);
    out.push(Number.isFinite(n) ? n : null);
  }
  return out;
}

export default RehearsalParser;
