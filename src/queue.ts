/**
 * A segmented byte queue over absolute source offsets.
 *
 * Chunks are stored by reference and never copied, so feeding one very large
 * buffer costs the parser no extra memory. Consumed segments are released; an
 * optional retention mark keeps bytes from the start of the record being read
 * available so its exact source text can be produced. A record that streams a
 * long note releases the mark early, so retained bytes stay bounded.
 */
interface Segment {
  start: number;
  bytes: Uint8Array;
}

const EMPTY = new Uint8Array(0);
const EMPTY_SEGMENT: Segment = { start: 0, bytes: EMPTY };
export class ByteQueue {
  private segs: Segment[] = [];
  private front = 0;
  private cursor = 0;
  private total = 0;
  private hold: number | null = null;

  /** Absolute offset of the first unread byte. */
  get offset(): number {
    return this.cursor;
  }

  /** Absolute offset just past the last byte received. */
  get end(): number {
    return this.total;
  }

  /** Unread bytes. */
  get length(): number {
    return this.total - this.cursor;
  }

  /**
   * Bytes the queue is actually holding in memory, including consumed bytes
   * kept alive by the retention mark. Used by tests to check the parser never
   * retains a whole record.
   */
  retainedBytes(): number {
    let held = 0;
    for (let i = this.front; i < this.segs.length; i++) {
      const seg = this.segs[i]!;
      const consumed = i === this.front ? this.cursor - seg.start : 0;
      held += seg.bytes.length - Math.max(0, consumed);
    }
    return held;
  }

  append(chunk: Uint8Array): void {
    if (chunk.length === 0) return;
    this.segs.push({ start: this.total, bytes: chunk });
    this.total += chunk.length;
  }

  /** Drop everything and restart at offset 0. */
  resetState(): void {
    this.segs = [];
    this.front = 0;
    this.cursor = 0;
    this.total = 0;
    this.hold = null;
  }

  /**
   * Retain bytes from `offset` onward (typically the start of the record being
   * read), or release the mark with null.
   */
  holdFrom(offset: number | null): void {
    this.hold = offset;
    this.release();
  }

  /** Byte at `index` relative to the next unread byte, or -1 if absent. */
  peek(index: number): number {
    const at = this.cursor + index;
    if (at >= this.total) return -1;
    const seg = this.segmentAt(at);
    return seg.bytes[at - seg.start]!;
  }

  /**
   * The largest contiguous unread run, starting at the cursor, that lies in
   * one segment. Empty when no bytes are available.
   */
  head(): Uint8Array {
    if (this.cursor >= this.total) return EMPTY;
    const seg = this.segmentAt(this.cursor);
    return seg.bytes.subarray(this.cursor - seg.start);
  }

  consume(length: number): void {
    if (length <= 0) return;
    this.cursor = Math.min(this.total, this.cursor + length);
    this.release();
  }

  /** Exact source text between two absolute offsets. Requires retention. */
  textFrom(from: number, to: number): string {
    if (to <= from) return '';
    const parts: Uint8Array[] = [];
    for (let i = this.segmentIndexAt(from); i < this.segs.length; i++) {
      const seg = this.segs[i]!;
      if (seg.start >= to) break;
      const localFrom = Math.max(0, from - seg.start);
      const localTo = Math.min(seg.bytes.length, to - seg.start);
      if (localTo > localFrom) parts.push(seg.bytes.subarray(localFrom, localTo));
    }
    if (parts.length === 0) return '';
    if (parts.length === 1) return Buffer.from(parts[0]!).toString('utf8');
    return Buffer.concat(parts.map((p) => Buffer.from(p))).toString('utf8');
  }

  /** Raw bytes between two absolute offsets, without decoding. */
  bytesFrom(from: number, to: number): Uint8Array {
    if (to <= from) return EMPTY;
    const parts: Uint8Array[] = [];
    for (let i = this.segmentIndexAt(from); i < this.segs.length; i++) {
      const seg = this.segs[i]!;
      if (seg.start >= to) break;
      const localFrom = Math.max(0, from - seg.start);
      const localTo = Math.min(seg.bytes.length, to - seg.start);
      if (localTo > localFrom) parts.push(seg.bytes.subarray(localFrom, localTo));
    }
    if (parts.length === 0) return EMPTY;
    if (parts.length === 1) return parts[0]!;
    return Buffer.concat(parts.map((p) => Buffer.from(p)));
  }

  /**
   * Copy of up to `length` unread bytes, crossing segment boundaries. Used
   * where a decision spans segments (CRLF, escapes, UTF-8 sequences).
   */
  window(length: number): Uint8Array {
    const available = Math.min(length, this.length);
    if (available <= 0) return EMPTY;
    const head = this.head();
    if (head.length >= available) return head.subarray(0, available);
    const out = new Uint8Array(available);
    let written = 0;
    let remaining = available;
    for (let i = this.segmentIndexAt(this.cursor); i < this.segs.length && remaining > 0; i++) {
      const seg = this.segs[i]!;
      const from = Math.max(0, this.cursor - seg.start);
      const take = Math.min(seg.bytes.length - from, remaining);
      out.set(seg.bytes.subarray(from, from + take), written);
      written += take;
      remaining -= take;
    }
    return out;
  }

  private release(): void {
    const keep = this.hold === null ? this.cursor : Math.min(this.cursor, this.hold);
    while (this.front < this.segs.length) {
      const seg = this.segs[this.front]!;
      if (seg.start + seg.bytes.length > keep) break;
      this.segs[this.front] = EMPTY_SEGMENT;
      this.front += 1;
    }
    if (this.front >= this.segs.length) {
      this.segs = [];
      this.front = 0;
    } else if (this.front > 64) {
      // Compact so the segment array never grows with the number of reads.
      this.segs = this.segs.slice(this.front);
      this.front = 0;
    }
  }

  private segmentAt(offset: number): Segment {
    return this.segs[this.segmentIndexAt(offset)]!;
  }

  private segmentIndexAt(offset: number): number {
    let lo = this.front;
    let hi = this.segs.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (this.segs[mid]!.start <= offset) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  }
}
