/**
 * Builds a large, realistic cut list without ever holding it in memory.
 *
 * Layout of the generated document:
 *   CUTLIST / SURFACE FRONT / many short PIECE+CUT blocks / one huge NOTE /
 *   more PIECE+CUT blocks / ENDSURFACE / SURFACE BACK / ... / END
 *
 * The tail comment declares the note length in bytes, so the generator must
 * produce exactly `noteBytes` bytes of UTF-8 body (including multi-byte text).
 */
import { createWriteStream } from 'node:fs';
import { once } from 'node:events';

export interface GenerateOptions {
  /** Total note body bytes (default 24 MiB). */
  noteBytes?: number;
  /** Number of pieces before and after the note on the front surface. */
  piecesBeforeNote?: number;
  piecesAfterNote?: number;
  /** Pieces on the back surface. */
  backPieces?: number;
  /** Cut lines per piece (default 3). */
  cutsPerPiece?: number;
  /** Desired approximate total file size in bytes; used for reporting only. */
  path: string;
}

export function noteBodySnippet(): string {
  return '值班备注：反面裁线切勿沿用正面段号 / 裁线 ENDPIECE CUT 9 999 ---\n第二行 mixed 内容 with 🙃 emoji\n';
}

/** Returns a note body of exactly `target` UTF-8 bytes. */
export function buildNoteBody(target: number): Buffer {
  const snippet = Buffer.from(noteBodySnippet(), 'utf8');
  const parts: Buffer[] = [];
  let remaining = target;
  while (remaining > 0) {
    if (remaining >= snippet.length) {
      parts.push(snippet);
      remaining -= snippet.length;
    } else {
      // Pad with ASCII so the final byte count is exact.
      parts.push(Buffer.alloc(remaining, 0x2e));
      remaining = 0;
    }
  }
  return Buffer.concat(parts, target);
}

function pieceText(serialPrefix: string, index: number, cuts: number, unit = 'mm'): string {
  const lines = [`PIECE ${serialPrefix}-${String(index).padStart(6, '0')}`];
  for (let cut = 1; cut <= cuts; cut += 1) {
    const value = (100 + index * 0.25 + cut).toFixed(2);
    lines.push(`CUT ${cut} ${value}${cut % 3 === 0 ? ` UNIT ${unit}` : ''}`);
  }
  lines.push('ENDPIECE');
  return `${lines.join('\n')}\n`;
}

export interface GenerateReport {
  path: string;
  bytes: number;
  noteBytes: number;
  cutLines: number;
  pieces: number;
}

/** Writes the generated document to `options.path`. */
export async function generateCutList(options: GenerateOptions): Promise<GenerateReport> {
  const noteBytes = options.noteBytes ?? 24 * 1024 * 1024;
  const before = options.piecesBeforeNote ?? 20_000;
  const after = options.piecesAfterNote ?? 20_000;
  const back = options.backPieces ?? 20_000;
  const cuts = options.cutsPerPiece ?? 3;

  const out = createWriteStream(options.path, { highWaterMark: 1 << 20 });
  let bytes = 0;
  let cutLines = 0;
  let pieces = 0;

  const write = async (text: string | Buffer): Promise<void> => {
    const buffer = typeof text === 'string' ? Buffer.from(text, 'utf8') : text;
    bytes += buffer.length;
    if (!out.write(buffer)) await once(out, 'drain');
  };

  await write('CUTLIST v2\n');
  await write('SURFACE FRONT PAGE 1 UNIT mm\n');
  for (let i = 0; i < before; i += 1) {
    await write(pieceText('F', i + 1, cuts));
    cutLines += cuts;
    pieces += 1;
  }

  const note = buildNoteBody(noteBytes);
  await write(`NOTE ${note.length}\n`);
  // Write the note in 256 KiB slices to keep the generator's own footprint low.
  for (let offset = 0; offset < note.length; offset += 256 * 1024) {
    await write(note.subarray(offset, Math.min(offset + 256 * 1024, note.length)));
  }
  await write('\n');

  for (let i = 0; i < after; i += 1) {
    await write(pieceText('G', i + 1, cuts));
    cutLines += cuts;
    pieces += 1;
  }
  await write('ENDSURFACE\n');

  await write('SURFACE BACK PAGE 1 UNIT mm\n');
  for (let i = 0; i < back; i += 1) {
    await write(pieceText('B', i + 1, cuts));
    cutLines += cuts;
    pieces += 1;
  }
  await write('ENDSURFACE\nEND\n');

  out.end();
  await once(out, 'finish');
  return { path: options.path, bytes, noteBytes: note.length, cutLines, pieces };
}
