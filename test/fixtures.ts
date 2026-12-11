/**
 * A deliberately awkward cut-list document used across the tests.
 *
 * It exercises: two independently numbered surfaces (front/back), a mirrored
 * piece whose segment numbers run downwards, a note containing structural
 * keywords and separators, multi-byte UTF-8 notes, a note attached before any
 * cut line, and explicit units at three levels.
 */
export function sampleDocument(): string {
  const noteLines = [
    '值班备注：交接班时请复核背面裁线\n',
    '--- ENDPIECE ENDSURFACE CUT 9 999 ---\n',
    '第二行 🙃 含 emoji 与全角字符\n',
    'CUT 7 123.5 NOTE 4\n',
  ];
  const note = noteLines.join('');
  const noteBytes = Buffer.byteLength(note, 'utf8');

  return [
    'CUTLIST v2',
    'SURFACE FRONT PAGE 1 UNIT mm',
    'PIECE A-100',
    'CUT 1 120.5',
    'CUT 2 80 UNIT cm',
    'CUT 3 45.25',
    `NOTE ${noteBytes}`,
    note,
    'ENDPIECE',
    'PIECE A-101 MIRROR',
    'CUT 10 99.5',
    'CUT 9 98.5',
    'CUT 8 97.5',
    'ENDPIECE',
    'ENDSURFACE',
    'SURFACE BACK PAGE 1 UNIT mm',
    'PIECE B-200',
    'CUT 1 12.75',
    'NOTE 0',
    'CUT 2 13.5 UNIT in',
    'ENDPIECE',
    'ENDSURFACE',
    'END',
    '',
  ].join('\n');
}

export function bytesOf(text: string): Uint8Array {
  return new Uint8Array(Buffer.from(text, 'utf8'));
}

/** Deterministic pseudo-random chunk splitter. */
export function splitChunks(
  bytes: Uint8Array,
  seed: number,
  maxChunk: number,
): Uint8Array[] {
  let state = seed >>> 0;
  const chunks: Uint8Array[] = [];
  let offset = 0;
  const next = (): number => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state;
  };
  while (offset < bytes.length) {
    const size = maxChunk <= 1 ? 1 : 1 + (next() % maxChunk);
    chunks.push(bytes.subarray(offset, Math.min(offset + size, bytes.length)));
    offset += size;
  }
  return chunks;
}

/** Strips chunk objects so event streams can be compared exactly. */
export function normalise(events: readonly unknown[]): unknown[] {
  const clone = events.map((event) => {
    const copy: Record<string, unknown> = { ...(event as Record<string, unknown>) };
    if (copy.bytes instanceof Uint8Array) {
      copy.bytes = Buffer.from(copy.bytes).toString('base64');
    }
    return copy;
  });
  return JSON.parse(
    JSON.stringify(clone, (_key, value) => {
      if (value instanceof Uint8Array) return Buffer.from(value).toString('base64');
      return value;
    }),
  );
}
