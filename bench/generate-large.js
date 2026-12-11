'use strict';

/**
 * Deterministic generator for a large weigh-slip stream.
 *
 * Exposed as a chunk iterator, so a 512 MB stream never needs to exist on
 * disk.  The same generator can be piped to a file:
 *
 *   node bench/generate-large.js --bytes 536870912 > /tmp/big.wslip
 *
 * Every record carries a note of `--note-bytes` bytes; every `--huge-every`
 * record carries `--huge-note-bytes` instead.  Notes contain raw newlines,
 * doubled quotes and CJK text, so the stream exercises exactly the shapes a
 * streaming parser must survive.  Net weights alternate between dot- and
 * comma-decimal spellings.  The layout is fully deterministic for a given
 * byte budget and seed.
 */

function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const NOTE_ALPHABET = '称量记录 备注 内容 ABCDEFG abcdefg 0123456789 引号 ';

function makeNote(seq, bytes, rng) {
  const parts = [];
  let size = 0;
  const head = `第${seq}号备注 ""复核 通过\n`; // quotes escaped by doubling
  parts.push(head);
  size += Buffer.byteLength(head, 'utf8');
  while (size < bytes) {
    const lineLen = 48 + Math.floor(rng() * 80);
    let line = '';
    for (let i = 0; i < lineLen; i += 1) {
      line += NOTE_ALPHABET[Math.floor(rng() * NOTE_ALPHABET.length)];
    }
    line += '\n';
    parts.push(line);
    size += Buffer.byteLength(line, 'utf8');
  }
  parts.push(`尾${seq}`);
  return parts.join('');
}

/** Cut a JS string at a UTF-8 byte budget without splitting a surrogate pair. */
function sliceUtf8(text, maxBytes) {
  let bytes = 0;
  let i = 0;
  while (i < text.length) {
    const code = text.codePointAt(i);
    const width = code > 0xffff ? 4 : Buffer.byteLength(String.fromCodePoint(code), 'utf8');
    if (bytes + width > maxBytes) break;
    bytes += width;
    i += code > 0xffff ? 2 : 1;
  }
  return i;
}

/**
 * @param {{bytes?: number, noteBytes?: number, hugeNoteBytes?: number,
 *           hugeEvery?: number, seed?: number, chunkBytes?: number}} [options]
 * @returns {Generator<Buffer>}
 */
function* generateChunks(options = {}) {
  const totalBytes = options.bytes === undefined ? 512 * 1024 * 1024 : options.bytes;
  const noteBytes = options.noteBytes === undefined ? 8 * 1024 : options.noteBytes;
  const hugeNoteBytes = options.hugeNoteBytes === undefined
    ? 3 * 1024 * 1024 : options.hugeNoteBytes;
  const hugeEvery = options.hugeEvery === undefined ? 4096 : options.hugeEvery;
  const seed = options.seed === undefined ? 20260101 : options.seed;
  const chunkBytes = options.chunkBytes === undefined ? 64 * 1024 : options.chunkBytes;
  const rng = mulberry32(seed);

  let emitted = 0;
  let seq = 0;
  let pending = '';

  const dot = (n) => `${Math.floor(n / 100)}.${String(n % 100).padStart(2, '0')}`;
  const comma = (n) => `${Math.floor(n / 100)},${String(n % 100).padStart(2, '0')}`;
  const grouped = (n) => `${Math.floor(n / 100).toLocaleString('en-US')}.${String(n % 100).padStart(2, '0')}`;

  while (emitted + Buffer.byteLength(pending, 'utf8') < totalBytes) {
    seq += 1;
    const huge = hugeEvery > 0 && seq % hugeEvery === 0;
    const noteSize = huge ? hugeNoteBytes : noteBytes;
    const note = makeNote(seq, noteSize, rng);
    const n = 100000 + Math.floor(rng() * 899999);
    const net = seq % 3 === 0 ? grouped(n) : (seq % 2 === 0 ? comma(n) : dot(n));
    pending +=
      `单号=W-${String(seq).padStart(6, '0')}\n` +
      `净重=${net}\n` +
      `单位=kg\n` +
      `备注="${note}"\n` +
      `END\n`;

    while (Buffer.byteLength(pending, 'utf8') >= chunkBytes) {
      const cut = sliceUtf8(pending, chunkBytes);
      const chunk = pending.slice(0, cut);
      pending = pending.slice(cut);
      emitted += Buffer.byteLength(chunk, 'utf8');
      yield Buffer.from(chunk, 'utf8');
    }
  }

  // Flush the remaining budget.  The cut may land inside a record, leaving a
  // deliberate half slip for the importer to diagnose at EOF.
  const room = totalBytes - emitted;
  if (room > 0 && pending.length > 0) {
    const cut = sliceUtf8(pending, room);
    if (cut > 0) yield Buffer.from(pending.slice(0, cut), 'utf8');
  }
}

module.exports = { generateChunks, makeNote, sliceUtf8 };

if (require.main === module) {
  const args = process.argv.slice(2);
  const opts = {};
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '--bytes') opts.bytes = Number(args[++i]);
    else if (args[i] === '--note-bytes') opts.noteBytes = Number(args[++i]);
    else if (args[i] === '--huge-note-bytes') opts.hugeNoteBytes = Number(args[++i]);
    else if (args[i] === '--huge-every') opts.hugeEvery = Number(args[++i]);
    else if (args[i] === '--seed') opts.seed = Number(args[++i]);
    else if (args[i] === '--chunk-bytes') opts.chunkBytes = Number(args[++i]);
    else throw new Error(`unknown argument ${args[i]}`);
  }
  for (const chunk of generateChunks(opts)) process.stdout.write(chunk);
}
