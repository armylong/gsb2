'use strict';

/**
 * Streaming weigh-slip importer.
 *
 * ---------------------------------------------------------------------------
 * Input grammar
 * ---------------------------------------------------------------------------
 *
 * A stream is UTF-8 text with LF or CRLF line endings; leading blank lines and
 * a leading BOM are allowed.  It is a sequence of records, each made of
 * "key=value" field lines followed by an end-marker line:
 *
 *   record     := field_line+ end_line
 *   field_line := key sep value EOL
 *   sep        := "=" | ":" | "："
 *   value      := quoted | bare
 *   quoted     := '"' (any char | '""')* '"'     // may contain raw newlines
 *   end_line   := ws* ("END" | "结束" | "===") ws* EOL
 *
 * Keys are the Chinese names the field instruments print, plus some aliases:
 *
 *   单号 / 编号 / 记录号 / 记录标识 / id / ID   -> id
 *   净重 / net / net_weight / NET               -> netWeight
 *   单位 / unit / UNIT                          -> unit
 *   备注 / 说明 / note / remark                 -> note
 *
 * A quoted value may contain literal newlines and doubled quotes (""), and a
 * record ends only at its end marker.  A newline inside a note therefore can
 * never make a following net weight be attributed to another slip.
 *
 * ---------------------------------------------------------------------------
 * Split invariance
 * ---------------------------------------------------------------------------
 *
 * The parser is a byte-level state machine driven by one absolute cursor over
 * the stream.  A chunk boundary is never a semantic boundary: values are
 * decoded by a streaming UTF-8 decoder, quote runs are resolved across chunks,
 * and record positions are absolute byte offsets.  Every deterministic
 * decision (line end, record end, size caps) is taken at a byte position that
 * does not depend on chunking.  Therefore for any two chunkings of the same
 * bytes the emitted records and diagnostics are identical: same values, same
 * order, same seq numbers, same endReason.
 *
 * ---------------------------------------------------------------------------
 * Memory
 * ---------------------------------------------------------------------------
 *
 * Only the current record is retained.  Field values (quoted or bare) are
 * streamed into the record as bytes arrive; raw input is never buffered beyond
 * a short line head (a field name, its separator and the first value byte).
 * The head is capped at `maxLineBytes` and a record at `maxRecordBytes`; hitting
 * a cap drops the record with a diagnostic and resynchronises at the next end
 * marker.
 *
 * Record objects and their value strings belong to the caller.  The importer
 * keeps no reference to them and drains its event queue on every push().  With
 * records consumed as they are published, live memory beyond the emitted field
 * values is O(maxLineBytes), not O(input).
 */

const { StringDecoder } = require('string_decoder');
const { parseNetWeight } = require('./numbers');

const LF = 0x0a;
const QUOTE = 0x22;
const CR = 0x0d;
const SPACE = 0x20;
const TAB = 0x09;

const DEFAULT_END_MARKERS = Object.freeze(['END', '结束', '===']);

const KEY_ALIASES = new Map([
  ['单号', 'id'],
  ['编号', 'id'],
  ['记录号', 'id'],
  ['记录标识', 'id'],
  ['id', 'id'],
  ['ID', 'id'],
  ['净重', 'netWeight'],
  ['net', 'netWeight'],
  ['net_weight', 'netWeight'],
  ['NET', 'netWeight'],
  ['单位', 'unit'],
  ['unit', 'unit'],
  ['UNIT', 'unit'],
  ['备注', 'note'],
  ['说明', 'note'],
  ['note', 'note'],
  ['remark', 'note'],
]);

const FORMATS = new Set(['auto', 'dot-decimal', 'comma-decimal']);

const HEAD = 0;        // collecting key / separator / first value char
const BARE = 1;        // streaming a bare value to LF
const QUOTED = 2;      // inside a value quoted across lines
const QUOTED_Q = 3;    // saw a quote inside a quoted value; escape or close?
const AFTER_QUOTE = 4; // after a closing quote: spaces/CR until LF only
const SKIP_EOL = 5;    // drop bytes until the next LF

const HEAD_STEP = 256;

function assertOptions(options) {
  if (options === undefined || options === null) return {};
  if (typeof options !== 'object') throw new TypeError('options must be an object');
  const { maxRecordBytes, maxLineBytes, numberFormat, endMarkers, onRecord, onDiagnostic } = options;
  if (maxRecordBytes !== undefined &&
      (!Number.isInteger(maxRecordBytes) || maxRecordBytes < 64)) {
    throw new RangeError('maxRecordBytes must be an integer >= 64');
  }
  if (maxLineBytes !== undefined &&
      (!Number.isInteger(maxLineBytes) || maxLineBytes < 64)) {
    throw new RangeError('maxLineBytes must be an integer >= 64');
  }
  if (numberFormat !== undefined && !FORMATS.has(numberFormat)) {
    throw new RangeError(`unknown numberFormat: ${numberFormat}`);
  }
  if (endMarkers !== undefined &&
      (!Array.isArray(endMarkers) || endMarkers.length === 0 ||
       endMarkers.some((m) => typeof m !== 'string' || m.length === 0))) {
    throw new TypeError('endMarkers must be a non-empty array of non-empty strings');
  }
  if (onRecord !== undefined && typeof onRecord !== 'function') {
    throw new TypeError('onRecord must be a function');
  }
  if (onDiagnostic !== undefined && typeof onDiagnostic !== 'function') {
    throw new TypeError('onDiagnostic must be a function');
  }
  return options;
}

function asBuffer(chunk) {
  if (Buffer.isBuffer(chunk)) return chunk;
  if (typeof chunk === 'string') return Buffer.from(chunk, 'utf8');
  if (chunk instanceof Uint8Array) {
    return Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
  }
  throw new TypeError('push() expects a Buffer, Uint8Array or string');
}

function findSep(text, from) {
  for (let i = from; i < text.length; i += 1) {
    const c = text.charCodeAt(i);
    if (c === 0x3d /* = */ || c === 0x3a /* : */ || c === 0xff1a /* ： */) return i;
  }
  return -1;
}

function skipSpace(text, from) {
  let i = from;
  while (i < text.length && (text[i] === ' ' || text[i] === '\t')) i += 1;
  return i;
}

/**
 * Parse the head of a field line: leading whitespace, key, separator, spaces,
 * then the first value character.
 *
 * Returns null when the line has no plausible separator yet (more bytes may be
 * needed), `{ pending: true }` when the value has not started, or a descriptor
 * with `kind` "bare" / "quoted" and the byte offset where the value starts.
 */
function parseHead(text) {
  const lead = text.length - text.replace(/^\s+/, '').length;
  if (lead === text.length) return { blank: true };
  const sep = findSep(text, lead);
  if (sep <= lead) return null;
  const key = text.slice(lead, sep).trim();
  const v = skipSpace(text, sep + 1);
  if (v >= text.length) return { pending: true, key, field: KEY_ALIASES.get(key) };
  const valueStartByte = Buffer.byteLength(text.slice(0, v + 1), 'utf8');
  if (text[v] === '"') {
    return { kind: 'quoted', key, field: KEY_ALIASES.get(key), valueStartByte, valueTextFrom: v + 1 };
  }
  return {
    kind: 'bare',
    key,
    field: KEY_ALIASES.get(key),
    valueStartByte: Buffer.byteLength(text.slice(0, v), 'utf8'),
    valueTextFrom: v,
  };
}

function createImporter(rawOptions) {
  const options = assertOptions(rawOptions);
  const maxRecordBytes = options.maxRecordBytes === undefined
    ? 4 * 1024 * 1024
    : options.maxRecordBytes;
  const maxLineBytes = options.maxLineBytes === undefined
    ? 64 * 1024
    : Math.min(options.maxLineBytes, maxRecordBytes);
  const numberFormat = options.numberFormat || 'auto';
  const endMarkers = options.endMarkers ? options.endMarkers.slice() : DEFAULT_END_MARKERS.slice();
  const endMarkerSet = new Set(endMarkers);
  const onRecord = options.onRecord || null;
  const onDiagnostic = options.onDiagnostic || null;

  let ended = false;

  // Absolute byte cursor; physical-line bookkeeping.
  let offset = 0;
  let lineNo = 1;
  let lineStart = 0;

  // Head buffer, bounded by maxLineBytes.  `headStr` is decoded with a
  // streaming decoder so a chunk boundary in the middle of a multi-byte
  // character never yields replacement characters (the partial tail is held
  // until the next chunk completes it).
  let pieces = [];
  let piecesLen = 0;
  let headStr = '';
  let headDecoder = new StringDecoder('utf8');

  // Current record.
  let rec = null;

  // Streaming value accumulator shared by bare and quoted values.  Pieces
  // are collected and joined once when the field ends: repeated string
  // concatenation would be O(n^2) for multi-megabyte notes.
  let valueParts = [];
  let valueDecoder = null;
  let valueField = null;
  let valueKind = null;       // 'bare' | 'quoted'

  let state = HEAD;

  // Diagnostics whose position needs the current line's end byte are queued
  // until that byte is known, so chunking cannot change their positions.
  let pendingTrailing = null;
  let pendingUnknown = null;
  let pendingDuplicate = null;

  let recordSeq = 0;
  let diagnosticSeq = 0;
  let events = [];

  // ---- output ------------------------------------------------------------

  function diagnostic(code, message, position, detail) {
    const event = { type: 'diagnostic', seq: ++diagnosticSeq, code, message, position };
    if (detail !== undefined) event.detail = detail;
    events.push(event);
    if (onDiagnostic) onDiagnostic(event);
  }

  function drain() {
    if (events.length === 0) return [];
    const out = events;
    events = [];
    return out;
  }

  // ---- head buffer -------------------------------------------------------

  function pushPiece(buf, from, to) {
    if (to > from) {
      const piece = buf.subarray(from, to);
      pieces.push(piece);
      piecesLen += piece.length;
      headStr += headDecoder.write(piece);
    }
  }

  function headText() {
    return headStr;
  }

  function headBytes() {
    if (piecesLen === 0) return Buffer.alloc(0);
    if (pieces.length === 1) return pieces[0];
    return Buffer.concat(pieces, piecesLen);
  }

  function resetHead() {
    pieces = [];
    piecesLen = 0;
    headStr = '';
    headDecoder = new StringDecoder('utf8');
  }

  // ---- record lifecycle --------------------------------------------------

  function startRecord(startByte, startLine) {
    rec = {
      startOffset: startByte,
      startLine,
      fields: { id: undefined, netWeight: undefined, unit: undefined, note: undefined },
      netCanonical: undefined,
      poisoned: false,
    };
  }

  function clearValue() {
    valueParts = [];
    valueDecoder = null;
    valueField = null;
    valueKind = null;
  }

  function poison(code, message, position, detail) {
    if (!rec) {
      diagnostic('stray-data', message, position, detail);
      state = SKIP_EOL;
      resetHead();
      clearValue();
      return;
    }
    if (!rec.poisoned) {
      rec.poisoned = true;
      diagnostic(code, message, position, detail);
    }
    clearValue();
    resetHead();
    state = SKIP_EOL;
  }

  function finishField(field, rawValue, position) {
    if (!rec) return;
    if (field === 'note') {
      rec.fields.note = rawValue;
      return;
    }
    const v = rawValue.trim();
    if (v === '') {
      poison('empty-value', `empty value for field "${field}"`, position, { field });
      return;
    }
    if (field === 'netWeight') {
      const parsed = parseNetWeight(v, { numberFormat });
      if (!parsed.ok) {
        poison('invalid-net-weight',
          `invalid net weight ${JSON.stringify(v)}: ${parsed.reason}`,
          position, { field, value: v, reason: parsed.reason });
        return;
      }
      rec.netCanonical = parsed.value;
      rec.fields.netWeight = v;
      return;
    }
    rec.fields[field] = v;
  }

  function publish(endOffset, endLine, endMarker) {
    const fields = rec.fields;
    const missing = [];
    if (fields.id === undefined) missing.push('id');
    if (rec.netCanonical === undefined) missing.push('netWeight');
    if (fields.unit === undefined) missing.push('unit');
    if (missing.length !== 0) {
      diagnostic('incomplete-record',
        `record ended without required field(s): ${missing.join(', ')}`,
        { start: rec.startOffset, end: endOffset, line: rec.startLine, endLine },
        { reason: 'missing-fields', missing, endReason: 'terminator', endMarker });
      rec = null;
      return;
    }
    const record = {
      type: 'record',
      seq: ++recordSeq,
      id: fields.id,
      netWeight: rec.netCanonical,
      netWeightSource: fields.netWeight,
      unit: fields.unit,
      note: fields.note === undefined ? '' : fields.note,
      endReason: 'terminator',
      endMarker,
      position: { start: rec.startOffset, end: endOffset, line: rec.startLine, endLine },
    };
    rec = null;
    events.push(record);
    if (onRecord) onRecord(record);
  }

  function tooLargeMessage() {
    return `record exceeds maxRecordBytes (${maxRecordBytes}); resynchronising at next end marker`;
  }

  function capCheck(absByte) {
    if (!rec || rec.poisoned) return false;
    if (absByte - rec.startOffset > maxRecordBytes) {
      // The report position is derived from the cap, never from the chunk
      // boundary that happened to expose the overrun.
      const at = rec.startOffset + maxRecordBytes + 1;
      poison('record-too-large', tooLargeMessage(),
        { start: rec.startOffset, end: at, line: rec.startLine },
        { maxRecordBytes });
      return true;
    }
    return false;
  }

  // ---- value streaming ---------------------------------------------------

  function beginValue(field, kind) {
    valueParts = [];
    valueDecoder = new StringDecoder('utf8');
    valueField = field;
    valueKind = kind;
  }

  function appendValueBytes(buf, from, to) {
    if (to > from) valueParts.push(valueDecoder.write(buf.subarray(from, to)));
  }

  function appendValueText(text) {
    valueParts.push(text);
  }

  function endValue(position) {
    const field = valueField;
    const bare = valueKind === 'bare';
    const parts = valueParts;
    if (valueDecoder) {
      const tail = valueDecoder.end();
      if (tail !== '') parts.push(tail);
    }
    let raw = parts.length === 1 ? parts[0] : parts.join('');
    if (bare) raw = raw.replace(/[\r\t ]+$/, '');
    clearValue();
    finishField(field, raw, position);
  }

  // ---- byte machine ------------------------------------------------------

  function newLine(absOffset) {
    lineNo += 1;
    lineStart = absOffset;
  }

  function flushLineDiagnostics(endByte) {
    if (pendingTrailing) {
      const p = pendingTrailing;
      pendingTrailing = null;
      diagnostic('unexpected-trailing-data',
        'unexpected text after a closing quote',
        { start: p.start, end: endByte, line: p.line },
        { field: 'value' });
    }
    if (pendingUnknown) {
      const p = pendingUnknown;
      pendingUnknown = null;
      diagnostic('unknown-field', `unknown field ${JSON.stringify(p.key)}`,
        { start: lineStart, end: endByte, line: p.line }, { key: p.key });
    }
    if (pendingDuplicate) {
      const p = pendingDuplicate;
      pendingDuplicate = null;
      diagnostic('duplicate-field', `duplicate field ${JSON.stringify(p.key)}`,
        { start: lineStart, end: endByte, line: p.line }, { key: p.key });
    }
  }

  function tooLongHead(message) {
    const at = lineStart + maxLineBytes + 1; // deterministic cap boundary
    if (rec && !rec.poisoned) {
      poison('record-too-large', message,
        { start: rec.startOffset, end: at, line: rec.startLine }, { maxLineBytes });
    } else if (rec === null) {
      diagnostic('line-too-long', message,
        { start: lineStart, end: at, line: lineNo }, { maxLineBytes });
      state = SKIP_EOL;
    } else {
      state = SKIP_EOL;
    }
    resetHead();
  }

  /**
   * Handle one physical line whose LF has just been found (or EOF at `lineEnd`
   * for the last line without an LF).  The line content is `text`.
   */
  function completePlainLine(text, linePosition) {
    flushLineDiagnostics(linePosition.end);
    const trimmed = text.trim();
    if (trimmed === '') return; // blank line

    if (rec && rec.poisoned) {
      if (endMarkerSet.has(trimmed)) rec = null;
      return;
    }

    if (endMarkerSet.has(trimmed)) {
      if (rec === null) {
        diagnostic('unexpected-end',
          `end marker "${trimmed}" without an open record`, linePosition,
          { endMarker: trimmed });
      } else {
        publish(linePosition.end, linePosition.line, trimmed);
      }
      return;
    }

    if (rec === null) startRecord(linePosition.start, linePosition.line);
    if (rec.poisoned) return;

    const head = parseHead(text);
    if (head === null || head.blank) {
      poison('unexpected-line',
        `expected "key=value" or an end marker, got ${JSON.stringify(trimmed)}`,
        linePosition, { text: trimmed });
      return;
    }
    if (head.pending) {
      // "key=" with nothing after it; keep a field entry for consistency.
      if (!head.field) {
        poison('unknown-field', `unknown field ${JSON.stringify(head.key)}`,
          linePosition, { key: head.key });
      } else if (rec.fields[head.field] !== undefined) {
        poison('duplicate-field', `duplicate field ${JSON.stringify(head.key)}`,
          linePosition, { key: head.key });
      } else {
        finishField(head.field, '', linePosition);
      }
      return;
    }
    if (!head.field) {
      diagnostic('unknown-field', `unknown field ${JSON.stringify(head.key)}`,
        linePosition, { key: head.key });
      return;
    }
    if (rec.fields[head.field] !== undefined) {
      poison('duplicate-field', `duplicate field ${JSON.stringify(head.key)}`,
        linePosition, { key: head.key });
      return;
    }
    finishField(head.field, text.slice(head.valueTextFrom), linePosition);
  }

  function openFieldHead(head) {
    // Called once the head is decided as bare or quoted.
    if (rec === null) startRecord(lineStart, lineNo);
    if (rec.poisoned) return;
    if (!head.field) {
      pendingUnknown = { key: head.key, line: lineNo };
      state = SKIP_EOL;
      resetHead();
      return;
    }
    if (rec.fields[head.field] !== undefined) {
      rec.poisoned = true;
      pendingDuplicate = { key: head.key, line: lineNo };
      clearValue();
      state = SKIP_EOL;
      resetHead();
    }
  }

  function consumeHeadPart(buf, from, to, base) {
    let i = from;
    while (i < to) {
      if (state === BARE) {
        appendValueBytes(buf, i, to);
        i = to;
        if (capCheck(base + i)) return i;
        return i;
      }

      const take = Math.min(to - i, HEAD_STEP);
      pushPiece(buf, i, i + take);
      i += take;

      const head = parseHead(headText());
      if (head === null || head.blank || head.pending) {
        // Still undecided; only give up once the head is implausibly long.
        if (piecesLen > maxLineBytes) {
          tooLongHead(`line head exceeds maxLineBytes (${maxLineBytes}); line skipped`);
          return i;
        }
        continue;
      }

      if (head.kind === 'bare') {
        openFieldHead(head);
        if (state === SKIP_EOL) return i;
        const b = headBytes();
        beginValue(head.field, 'bare');
        appendValueBytes(b, head.valueStartByte, b.length);
        resetHead();
        state = BARE;
        // Bytes after the already-buffered head belong to the value too.
        if (i < to) {
          appendValueBytes(buf, i, to);
          i = to;
        }
        if (capCheck(base + i)) return i;
        return i;
      }

      // Quoted value.
      openFieldHead(head);
      if (state === SKIP_EOL) return i;
      const b = headBytes();
      resetHead();
      beginValue(head.field, 'quoted');
      state = QUOTED;
      // `b` starts at the line's first byte, so its base is lineStart.
      consumeQuotedPart(b, head.valueStartByte, b.length, lineStart);
      if (state === SKIP_EOL) return i;
      if (i < to) {
        consumeQuotedPart(buf, i, to, base);
        i = to;
      }
      return i;
    }
    return i;
  }

  function consumeQuotedPart(buf, from, to, absBase) {
    let i = from;
    while (i < to) {
      if (state === QUOTED) {
        const q = buf.indexOf(QUOTE, i);
        if (q === -1 || q >= to) {
          appendValueBytes(buf, i, to);
          i = to;
        } else {
          appendValueBytes(buf, i, q);
          i = q + 1;
          state = QUOTED_Q;
        }
      } else if (state === QUOTED_Q) {
        if (buf[i] === QUOTE) {
          appendValueText('"');
          i += 1;
          state = QUOTED;
        } else {
          endValue({ line: lineNo });
          // finishField may have rejected the value and moved to SKIP_EOL;
          // do not step back into the trailing-whitespace scan then.
          if (state !== SKIP_EOL) state = AFTER_QUOTE;
        }
      } else if (state === AFTER_QUOTE) {
        const c = buf[i];
        if (c === SPACE || c === TAB || c === CR) {
          i += 1;
        } else {
          if (!rec || !rec.poisoned) {
            if (rec) rec.poisoned = true;
            pendingTrailing = { start: absBase + i, line: lineNo };
          }
          clearValue();
          resetHead();
          state = SKIP_EOL;
          return;
        }
      } else {
        return;
      }
      if (capCheck(absBase + i)) return;
    }
  }

  /**
   * A newline ends the current physical line.  In quoted states it either
   * belongs to the value or closes a trailing quote.
   */
  /**
   * A newline with a quoted value open.  Returns the state for the next line:
   * QUOTED if the value continues, HEAD if the value closed exactly at this
   * line's end.  (AFTER_QUOTE means only spaces preceded the LF.)
   */
  function quotedNewline() {
    if (state === QUOTED) {
      const last = valueParts.length - 1;
      if (last >= 0 && valueParts[last].endsWith('\r')) {
        valueParts[last] = valueParts[last].slice(0, -1);
      }
      valueParts.push('\n');
      return QUOTED;
    }
    if (state === QUOTED_Q) {
      endValue({ line: lineNo }); // a lone quote right before LF closes it
      return HEAD;
    }
    return HEAD; // AFTER_QUOTE
  }

  // ---- push --------------------------------------------------------------

  function push(chunk) {
    if (ended) throw new Error('importer already ended');
    const buf = asBuffer(chunk);
    if (buf.length === 0) return [];

    const base = offset;
    let i = 0;

    while (i < buf.length) {
      if (state === SKIP_EOL) {
        const nl = buf.indexOf(LF, i);
        if (nl === -1) {
          i = buf.length;
          break;
        }
        i = nl + 1;
        offset = base + i;
        flushLineDiagnostics(offset);
        newLine(offset);
        state = HEAD;
        resetHead();
        continue;
      }

      if (state === HEAD || state === BARE) {
        const nl = buf.indexOf(LF, i);
        const stop = nl === -1 ? buf.length : nl;
        consumeHeadPart(buf, i, stop, base);
        i = stop;

        if (state === HEAD || state === BARE) {
          if (nl === -1) {
            i = buf.length;
            offset = base + i;
            break;
          }
          const raw = headBytes();
          resetHead();
          const lineEnd = base + nl + 1;
          const linePosition = { start: lineStart, end: lineEnd, line: lineNo };
          i = nl + 1;
          offset = lineEnd;
          if (state === BARE) {
            endValue(linePosition);
            state = HEAD;
          } else {
            completePlainLine(raw.toString('utf8'), linePosition);
            if (state === SKIP_EOL) state = HEAD; // its LF was just consumed
          }
          newLine(offset);
          resetHead();
          continue;
        }

        // A quoted value opened in this line: the LF belongs to the value.
        if (state === QUOTED || state === QUOTED_Q || state === AFTER_QUOTE) {
          if (nl === -1) {
            i = buf.length;
            offset = base + i;
            break;
          }
          i = nl + 1;
          offset = base + i;
          state = quotedNewline();
          newLine(offset);
          resetHead();
          continue;
        }
        if (state === SKIP_EOL) {
          if (nl === -1) {
            i = buf.length;
            offset = base + i;
            break;
          }
          i = nl + 1;
          offset = base + i;
          flushLineDiagnostics(offset);
          newLine(offset);
          state = HEAD;
          resetHead();
          continue;
        }
        continue;
      }

      // QUOTED / QUOTED_Q / AFTER_QUOTE
      const nl = buf.indexOf(LF, i);
      const stop = nl === -1 ? buf.length : nl;
      consumeQuotedPart(buf, i, stop, base);
      i = stop;

      if (state === SKIP_EOL) {
        if (nl === -1) {
          i = buf.length;
          offset = base + i;
          break;
        }
        i = nl + 1;
        offset = base + i;
        flushLineDiagnostics(offset);
        newLine(offset);
        state = HEAD;
        resetHead();
        continue;
      }
      if (state === QUOTED || state === QUOTED_Q || state === AFTER_QUOTE) {
        if (nl === -1) {
          i = buf.length;
          offset = base + i;
          break;
        }
        i = nl + 1;
        offset = base + i;
        state = quotedNewline();
        newLine(offset);
        resetHead();
        continue;
      }
      continue;
    }

    offset = base + buf.length;
    return drain();
  }

  // ---- end ---------------------------------------------------------------

  function end() {
    if (ended) throw new Error('importer already ended');
    ended = true;

    if (state === BARE) {
      // Final bare value without an LF.
      endValue({ start: lineStart, end: offset, line: lineNo });
      state = HEAD;
    } else if (state === HEAD && piecesLen !== 0) {
      // Final line without an LF.
      const raw = headBytes();
      const linePosition = { start: lineStart, end: offset, line: lineNo };
      resetHead();
      completePlainLine(raw.toString('utf8'), linePosition);
    }

    if (state === QUOTED_Q) {
      endValue({ line: lineNo });
      state = AFTER_QUOTE;
    }

    const insideQuote = state === QUOTED || state === QUOTED_Q;
    if (rec && rec.poisoned) {
      rec = null; // already diagnosed when poisoned
    } else if (rec) {
      const present = Object.keys(rec.fields).filter((k) => rec.fields[k] !== undefined);
      diagnostic('incomplete-record',
        insideQuote
          ? 'stream ended inside a quoted value'
          : 'stream ended before the record end marker',
        { start: rec.startOffset, end: offset, line: rec.startLine },
        {
          reason: insideQuote ? 'unterminated-quote' : 'missing-end-marker',
          endReason: 'eof',
          fieldsPresent: present,
        });
      rec = null;
    }

    flushLineDiagnostics(offset);
    state = HEAD;
    clearValue();
    resetHead();
    return drain();
  }

  return {
    push,
    end,
    get position() {
      return { offset, line: lineNo, lineStart };
    },
  };
}

/**
 * Whole-string convenience wrapper (tests, small files).
 * @param {string} text
 * @param {object} [options]
 * @returns {{records: object[], diagnostics: object[]}}
 */
function importString(text, options = {}) {
  return importChunks([Buffer.from(text, 'utf8')], options);
}

/**
 * Convenience wrapper over an iterable of chunks (Buffers, Uint8Arrays or
 * strings).  Callbacks are optional; events are also collected here.
 * @param {Iterable<Buffer|Uint8Array|string>} chunks
 * @param {object} [options]
 * @returns {{records: object[], diagnostics: object[]}}
 */
function importChunks(chunks, options = {}) {
  const records = [];
  const diagnostics = [];
  const importer = createImporter(options);
  const collect = (events) => {
    for (const e of events) {
      if (e.type === 'record') records.push(e);
      else diagnostics.push(e);
    }
  };
  for (const chunk of chunks) collect(importer.push(chunk));
  collect(importer.end());
  return { records, diagnostics };
}

module.exports = {
  createImporter,
  importString,
  importChunks,
  parseNetWeight,
  DEFAULT_END_MARKERS,
};
