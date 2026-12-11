'use strict';

// Growable typed arrays in fixed-size blocks. Record tables live here (one
// integer word per field instead of one JS object per record). Blocks are
// never copied when the table grows: a push past the last block allocates one
// more 32 KiB block, so retained memory is the only cost (tail slack is under
// one block per vector).
//
// Index arithmetic: value i lives in blocks[i >>> SHIFT][i & MASK].

const SHIFT = 13; // 8192 entries per block
const SIZE = 1 << SHIFT;
const MASK = SIZE - 1;

class SegVec {
  constructor(Kind, initial) {
    this.Kind = Kind;
    this.blocks = [];
    this.n = 0;
    if (initial > 0) this.blocks.push(new Kind(SIZE));
  }

  _block(i) {
    return this.blocks[i >>> SHIFT];
  }

  push(v) {
    const slot = this.n & MASK;
    if (slot === 0 && this.blocks.length === (this.n >>> SHIFT)) {
      this.blocks.push(new this.Kind(SIZE));
    }
    this.blocks[this.n >>> SHIFT][slot] = v;
    return this.n++;
  }

  pushDefault() {
    return this.push(0);
  }

  get(i) {
    return this.blocks[i >>> SHIFT][i & MASK];
  }

  set(i, v) {
    this.blocks[i >>> SHIFT][i & MASK] = v;
  }

  get length() { return this.n; }
  get byteLength() { return this.blocks.length * SIZE * this.Kind.BYTES_PER_ELEMENT; }

  reset() {
    this.n = 0;
    this.blocks.length = 0;
  }
}

class U32Vec extends SegVec { constructor(initial) { super(Uint32Array, initial); } }
class U8Vec extends SegVec { constructor(initial) { super(Uint8Array, initial); } }

// Segmented byte arena: 1 MiB blocks allocated in fill order. An offset is
// blockIndex * SEG_SIZE + within, so any span is addressed by one integer even
// when it crosses a block boundary. Nothing is copied to grow.
const BSHIFT = 20;
const BSIZE = 1 << BSHIFT;
const BMASK = BSIZE - 1;
const SEG_SIZE = BSIZE;

class ByteArena {
  constructor() {
    this.blocks = [new Uint8Array(BSIZE)];
    this.n = 0;
  }

  _claim(extra) {
    const start = this.n;
    const end = start + extra;
    if (extra > 0) {
      const last = (end - 1) >>> BSHIFT;
      while (this.blocks.length <= last) this.blocks.push(new Uint8Array(BSIZE));
    }
    this.n = end;
    return start;
  }

  append(src, from, to) {
    const len = to - from;
    if (len <= 0) return this.n;
    const off = this._claim(len);
    let p = off;
    let done = 0;
    while (done < len) {
      const within = p & BMASK;
      const take = Math.min(BSIZE - within, len - done);
      this.blocks[p >>> BSHIFT].set(src.subarray(from + done, from + done + take), within);
      done += take;
      p += take;
    }
    return off;
  }

  appendByte(b) {
    const off = this._claim(1);
    this.blocks[off >>> BSHIFT][off & BMASK] = b;
    return off;
  }

  at(off) {
    return this.blocks[off >>> BSHIFT][off & BMASK];
  }

  slice(off, len) {
    if (len <= 0) return new Uint8Array(0);
    const out = new Uint8Array(len);
    let p = off;
    let done = 0;
    while (done < len) {
      const within = p & BMASK;
      const take = Math.min(BSIZE - within, len - done);
      out.set(this.blocks[p >>> BSHIFT].subarray(within, within + take), done);
      done += take;
      p += take;
    }
    return out;
  }

  // Copy [off, off+len) into dest at destPos. Returns len.
  copyInto(dest, destPos, off, len) {
    let p = off;
    let done = 0;
    while (done < len) {
      const within = p & BMASK;
      const take = Math.min(BSIZE - within, len - done);
      dest.set(this.blocks[p >>> BSHIFT].subarray(within, within + take), destPos + done);
      done += take;
      p += take;
    }
    return len;
  }

  // Copy arena span [srcOff, srcOff+len) to destOff (both within this arena).
  // Destination is assumed not to overlap the source (callers reserve dest
  // after the source spans are already written).
  copySpan(destOff, srcOff, len) {
    let p = srcOff;
    let d = destOff;
    let left = len;
    while (left > 0) {
      const si = p >>> BSHIFT;
      const di = d >>> BSHIFT;
      const sw = p & BMASK;
      const dw = d & BMASK;
      const take = Math.min(BSIZE - sw, BSIZE - dw, left);
      this.blocks[di].set(this.blocks[si].subarray(sw, sw + take), dw);
      p += take;
      d += take;
      left -= take;
    }
  }

  equals(off, len, src, s) {
    let p = off;
    let k = s;
    const kEnd = s + len;
    while (k < kEnd) {
      const within = p & BMASK;
      const take = Math.min(BSIZE - within, kEnd - k);
      const block = this.blocks[p >>> BSHIFT];
      for (let t = 0; t < take; t++) {
        if (block[within + t] !== src[k + t]) return false;
      }
      k += take;
      p += take;
    }
    return true;
  }

  equalsArena(off, len, off2, len2) {
    if (len !== len2) return false;
    let p = off;
    let q = off2;
    let left = len;
    while (left > 0) {
      const wi = p & BMASK;
      const wj = q & BMASK;
      const take = Math.min(BSIZE - wi, BSIZE - wj, left);
      const a = this.blocks[p >>> BSHIFT];
      const b = this.blocks[q >>> BSHIFT];
      for (let t = 0; t < take; t++) {
        if (a[wi + t] !== b[wj + t]) return false;
      }
      p += take;
      q += take;
      left -= take;
    }
    return true;
  }

  // Feed [off, off+len) to a hash object without gathering a copy. Spans that
  // cross blocks are fed one block-run at a time.
  updateHash(hash, off, len) {
    let p = off;
    let left = len;
    while (left > 0) {
      const within = p & BMASK;
      const take = Math.min(BSIZE - within, left);
      hash.update(this.blocks[p >>> BSHIFT].subarray(within, within + take));
      p += take;
      left -= take;
    }
  }

  get length() { return this.n; }
  get byteLength() { return this.blocks.length * BSIZE; }

  trim() {
    const need = Math.max(1, Math.ceil(this.n / BSIZE));
    while (this.blocks.length > need) this.blocks.pop();
  }
}

module.exports = { U32Vec, U8Vec, ByteArena, SEG_SIZE, SHIFT, SIZE };
