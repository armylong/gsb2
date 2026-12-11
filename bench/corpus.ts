import { createWriteStream } from 'node:fs';
import { once } from 'node:events';

export interface CorpusOptions {
  /** Target file size in bytes. */
  bytes: number;
  /** How many short sample records to interleave. */
  shortRecords: number;
  /** Size of the single long note, in decoded bytes. */
  longNoteBytes: number;
  /** Character used to fill the long note (3 bytes in UTF-8). */
  longNoteChar?: string;
  /** Approximate decoded bytes of each short record's note. */
  shortNoteBytes?: number;
}

export interface CorpusStats {
  bytes: number;
  shortRecords: number;
  longNoteBytes: number;
  /** Kiln number that holds the long note. */
  longNoteKiln: string;
  /** Byte offset at which the long note's opening quote appears. */
  longNoteOffset: number;
}

/**
 * Write a trial-log corpus directly to disk, a piece at a time, so building it
 * never needs the whole file in memory.
 *
 * The corpus is a chain of kilns. Every kiln but one holds short sample records
 * (sample numbers cycle, so the duplicate index stays small); one kiln in the
 * middle carries a single very long note. If the short records and the long
 * note do not reach the requested size, ordinary records are appended until
 * they do.
 */
export async function writeCorpus(path: string, options: CorpusOptions): Promise<CorpusStats> {
  const out = createWriteStream(path);
  let written = 0;
  const write = async (text: string): Promise<void> => {
    written += Buffer.byteLength(text);
    if (!out.write(text)) await once(out, 'drain');
  };

  const shortNoteBytes = options.shortNoteBytes ?? 600;
  const shortPerKiln = 50;
  const shortKilns = Math.ceil(options.shortRecords / shortPerKiln);
  const longNoteAt = Math.floor(shortKilns / 2);

  const pieceChars = Math.max(1, Math.floor(65536 / 3));
  const longNoteChar = options.longNoteChar ?? '釉';
  const pieceBytes = Buffer.byteLength(longNoteChar.repeat(pieceChars));
  const longNotePieces = Math.ceil(options.longNoteBytes / pieceBytes);

  let shortEmitted = 0;
  let longNoteKiln = '';
  let longNoteOffset = 0;
  let longNoteWritten = 0;

  for (let k = 0; k < shortKilns; k++) {
    const kilnNo = `K-${String(k).padStart(5, '0')}`;
    await write(`kiln ${kilnNo}\n`);
    await write('recipe 0001..0050 "透明釉 12%"\n');

    if (k === longNoteAt) {
      longNoteKiln = kilnNo;
      longNoteOffset = written;
      await write('sample 0001 1200 "');
      for (let p = 0; p < longNotePieces; p++) {
        await write(longNoteChar.repeat(pieceChars));
        longNoteWritten += pieceBytes;
      }
      await write('"\n');
      await write(`end ${kilnNo}\n`);
      continue;
    }

    for (let s = 0; s < shortPerKiln && shortEmitted < options.shortRecords; s++) {
      const sampleNo = String((s % 50) + 1).padStart(4, '0');
      const temp = 1000 + (s % 200);
      const note = 'x'.repeat(shortNoteBytes);
      const quoted = s % 10 === 0 ? `"${note}""q\\n"` : `"${note}"`;
      await write(`sample ${sampleNo} ${temp} ${quoted}\n`);
      shortEmitted += 1;
    }
    await write(`end ${kilnNo}\n`);
  }

  // Pad with ordinary records until the requested size is reached.
  if (written < options.bytes) {
    await write('kiln PAD\n');
    let pad = 0;
    while (written < options.bytes) {
      const note = 'p'.repeat(shortNoteBytes);
      await write(`sample ${String((pad % 50) + 1).padStart(4, '0')} ${1000 + (pad % 300)} "${note}"\n`);
      pad += 1;
    }
    await write('end PAD\n');
  }

  out.end();
  await once(out, 'close');
  return {
    bytes: written,
    shortRecords: shortEmitted,
    longNoteBytes: longNoteWritten,
    longNoteKiln,
    longNoteOffset,
  };
}
