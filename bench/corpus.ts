/**
 * Deterministic corpus generator for the memory check.
 *
 * Produces a mixed workload: a few very long notes (10-40 MB each) interleaved
 * with many small, rapidly updated sections (a handful of revisions each).
 * Everything is generated in bounded chunks, so the generator itself never
 * needs to hold the corpus in memory.
 */

export interface CorpusOptions {
  /** Total corpus size in bytes, approximate. */
  targetBytes: number;
  /** Size of chunks produced by the generator. */
  chunkBytes?: number;
  /** Seed for the deterministic pseudo-random generator. */
  seed?: number;
}

export interface CorpusStats {
  bytes: number;
  sections: number;
  longNotes: number;
  revisions: number;
}

export interface Corpus {
  chunks: () => Generator<Uint8Array, CorpusStats, void>;
  estimatedBytes: number;
}

const CJK = '冬夜海报光暖冷构图修订说明作者备注插图色彩对比度';
const ASCII = 'abcdefghijklmnopqrstuvwxyz0123456789_-. ';

class Rng {
  private state: number;

  constructor(seed: number) {
    this.state = seed >>> 0 || 0x9e3779b9;
  }

  next(): number {
    // xorshift32
    let x = this.state;
    x ^= x << 13;
    x >>>= 0;
    x ^= x >> 17;
    x ^= x << 5;
    x >>>= 0;
    this.state = x;
    return x / 0x100000000;
  }

  int(max: number): number {
    return Math.floor(this.next() * max);
  }
}

function filler(rng: Rng, byteLength: number): string {
  const parts: string[] = [];
  let bytes = 0;
  while (bytes < byteLength) {
    const cjk = rng.next() < 0.6;
    const count = Math.min(64, Math.ceil((byteLength - bytes) / (cjk ? 3 : 1)));
    let part = '';
    for (let i = 0; i < count; i++) {
      part += cjk ? CJK[rng.int(CJK.length)] : ASCII[rng.int(ASCII.length)];
    }
    parts.push(part);
    bytes += Buffer.byteLength(part, 'utf8');
  }
  return parts.join('');
}

/**
 * Build a corpus. The returned generator yields byte chunks; `estimatedBytes`
 * is the exact size the generator will produce.
 */
export function makeCorpus(options: CorpusOptions): Corpus {
  const chunkBytes = options.chunkBytes ?? 64 * 1024;
  const rng = new Rng(options.seed ?? 20261211);
  const target = options.targetBytes;
  const baseLongNotes = [10 << 20, 24 << 20, 40 << 20];
  // Scale long notes to the target: keep the mix, but do not overshoot.
  const longTarget = Math.max(0, Math.floor(target * 0.75));
  const longNoteBytes: number[] = [];
  let longBudget = longTarget;
  for (const base of baseLongNotes) {
    if (longBudget <= 0) break;
    const size = Math.min(base, longBudget);
    if (size < 1 << 20) break;
    longNoteBytes.push(size);
    longBudget -= size;
  }
  const longNotes = longNoteBytes.length;
  const revisionsPerSection = 3;
  const longTotal = longNoteBytes.reduce((sum, value) => sum + value, 0);
  const estimatedBytes = Math.min(target, longTotal + (target - longTotal));

  function* generate(): Generator<Uint8Array, CorpusStats, void> {
    let written = 0;
    let pending = '';
    let sections = 0;
    let writtenLongNotes = 0;
    let revisions = 0;

    const flush = function* (): Generator<Uint8Array, void, void> {
      while (Buffer.byteLength(pending, 'utf8') >= chunkBytes) {
        // Cut at a code point boundary.
        let units = 0;
        let bytes = 0;
        while (units < pending.length) {
          const code = pending.codePointAt(units) as number;
          const width = code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
          if (bytes + width > chunkBytes) break;
          bytes += width;
          units += code > 0xffff ? 2 : 1;
        }
        const piece = pending.slice(0, units);
        pending = pending.slice(units);
        written += Buffer.byteLength(piece, 'utf8');
        yield Buffer.from(piece, 'utf8');
      }
    };

    for (let index = 0; index < longNotes && written < target; index++) {
      const size = longNoteBytes[index] as number;
      const id = `LONG-${index}`;
      pending += `##figure ${id}\ntitle = "长备注 ${index}"\n`;
      // Build the giant heredoc body incrementally.
      pending += 'note = <<-EOT\n';
      yield* flush();
      let bodyBytes = 0;
      while (bodyBytes < size) {
        const piece = filler(rng, Math.min(1 << 20, size - bodyBytes));
        bodyBytes += Buffer.byteLength(piece, 'utf8');
        pending += piece;
        if (rng.next() < 0.3) pending += '\n';
        yield* flush();
      }
      pending += '\nEOT\n';
      const revisionCount = 4 + index * 2;
      for (let r = 0; r < revisionCount; r++) {
        pending += `revision r${r} 2026-01-0${(r % 9) + 1}: "修订 ${r} 的说明文字"\n`;
        revisions++;
      }
      pending += `##end ${id}\n`;
      sections++;
      writtenLongNotes++;
      yield* flush();
    }

    let small = 0;
    while (written < target) {
      const id = `S${small}`;
      pending += `##figure ${id}\nlabel = "小段 ${small}"\n@ "更新说明 ${small} 内容 ${filler(rng, 40)}"\n`;
      for (let r = 0; r < revisionsPerSection; r++) {
        pending += `revision v${r}: "第 ${r} 版修订补充"\n`;
        revisions++;
      }
      pending += `##end ${id}\n`;
      sections++;
      small++;
      if (small % 16 === 0) yield* flush();
    }
    yield* flush();
    if (pending.length > 0) {
      written += Buffer.byteLength(pending, 'utf8');
      yield Buffer.from(pending, 'utf8');
      pending = '';
    }
    return { bytes: written, sections, longNotes: writtenLongNotes, revisions };
  }

  return { chunks: generate, estimatedBytes };
}
