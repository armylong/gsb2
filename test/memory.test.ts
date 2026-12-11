/**
 * The headline scenario: a 120 MB cut list that contains one 24 MB note and a
 * very large number of short cut lines.
 *
 * Asserts three things the task calls out:
 *   1. the first cut lines are readable from the very first chunks;
 *   2. parsing does not grow with file size (retained extra memory < 24 MB);
 *   3. the 24 MB note is never materialised as one string/buffer.
 *
 * Run with `node --expose-gc` (npm test does this) so `global.gc` is available.
 */
import { strict as assert } from 'node:assert';
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { createReadStream } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { CutListParser } from '../src/parser.js';
import { generateCutList } from '../scripts/generate.js';

const dir = mkdtempSync(join(tmpdir(), 'cutlist-mem-'));
after(() => rmSync(dir, { recursive: true, force: true }));

const NOTE_BYTES = 24 * 1024 * 1024;

function liveMemory(): number {
  if (global.gc) global.gc();
  const usage = process.memoryUsage();
  return usage.heapUsed + usage.arrayBuffers;
}

test('120 MB / 24 MB note: early cuts, bounded memory', async () => {
  const file = join(dir, 'cutlist-120mb.txt');
  const started = Date.now();
  const report = await generateCutList({
    path: file,
    noteBytes: NOTE_BYTES,
    piecesBeforeNote: 410_000,
    piecesAfterNote: 410_000,
    backPieces: 410_000,
    cutsPerPiece: 3,
  });
  const size = statSync(file).size;
  assert.ok(size >= 110 * 1024 * 1024, `generated file too small: ${size}`);
  assert.ok(size <= 130 * 1024 * 1024, `generated file too large: ${size}`);
  process.stderr.write(
    `[memory test] generated ${(size / 1024 / 1024).toFixed(1)} MB in ${Date.now() - started} ms\n`,
  );

  const baseline = liveMemory();
  let retainedPeak = baseline;
  let chunkIndex = 0;
  let firstCutChunk = -1;
  let firstCutByte = -1;
  let cutLines = 0;
  let notes = 0;
  let maxNoteChunk = 0;
  let diagnostics = 0;
  const noteChunkBytes = 64 * 1024;

  const parser = new CutListParser({
    collectEvents: false,
    noteChunkBytes,
    onEvent: (event) => {
      if (event.type === 'cutLine') {
        cutLines += 1;
        if (firstCutChunk < 0) {
          // chunkIndex is 1-based here: increment happens before push().
          firstCutChunk = chunkIndex;
          firstCutByte = event.cut.byteStart;
        }
      } else if (event.type === 'noteEnd') {
        notes += 1;
      } else if (event.type === 'noteChunk') {
        if (event.bytes.length > maxNoteChunk) maxNoteChunk = event.bytes.length;
      } else if (event.type === 'diagnostic') {
        diagnostics += 1;
      }
    },
  });

  const parseStart = Date.now();
  await new Promise<void>((resolve, reject) => {
    const stream = createReadStream(file, { highWaterMark: 64 * 1024 });
    stream.on('data', (raw) => {
      chunkIndex += 1;
      parser.push(raw as Buffer);
      // Sampling GC every 16 chunks keeps the measurement honest without
      // dominating runtime.
      if (chunkIndex % 16 === 0) {
        const live = liveMemory();
        if (live > retainedPeak) retainedPeak = live;
      }
    });
    stream.on('error', reject);
    stream.on('end', () => {
      parser.end();
      resolve();
    });
  });
  const parseMs = Date.now() - parseStart;

  assert.equal(diagnostics, 0);
  assert.equal(cutLines, report.cutLines);
  assert.equal(cutLines, 3_690_000);
  assert.equal(notes, 1);
  // Requirement 3: cuts are visible immediately, long before the 24 MB note.
  assert.equal(firstCutByte, 55);
  assert.equal(firstCutChunk, 1);
  // The note is delivered in bounded chunks and never as one blob.
  assert.ok(maxNoteChunk <= noteChunkBytes);
  assert.equal(parser.consumed, size);
  assert.equal(parser.confirmed, size);

  const retainedMB = (retainedPeak - baseline) / 1024 / 1024;
  process.stderr.write(
    `[memory test] ${cutLines} cuts, ${((size / 1024 / 1024) / (parseMs / 1000)).toFixed(0)} MB/s, retained peak +${retainedMB.toFixed(1)} MB\n`,
  );
  assert.ok(
    retainedMB < 24,
    `retained extra memory ${retainedMB.toFixed(1)} MB exceeded the 24 MB budget`,
  );
  // The 24 MB note is larger than the budget; if it were ever materialised as
  // a string or a single buffer this would fail.
  assert.ok(retainedMB < NOTE_BYTES / 1024 / 1024);
});
