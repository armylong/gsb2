'use strict';

// Byte-key index over the shared segmented arena. Rows are dense insertion
// indices addressing canonical name bytes as (off[row], len[row]); the bytes
// themselves live in the parser's single ByteArena, so each name is stored
// exactly once no matter how many tables mention it.
//
// Keys are canonicalised by the caller (backslash escapes removed) before
// insertion. lookups accept either a query byte buffer (a raw physical line /
// token) or another arena span.

const OFFSET = 0x811c9dc5 | 0;
const PRIME = 0x01000193;
const SEG_BITS = 20;
const SEG_SIZE = 1 << SEG_BITS;
const SEG_MASK = SEG_SIZE - 1;

function mixBytes(bytes, start, end, seed) {
  let h = (OFFSET ^ seed) >>> 0;
  for (let i = start; i < end; i++) {
    h = (h ^ bytes[i]) >>> 0;
    h = Math.imul(h, PRIME) >>> 0;
  }
  return finalize(h);
}

function mixArena(arena, off, len, seed) {
  let h = (OFFSET ^ seed) >>> 0;
  let p = off;
  let left = len;
  while (left > 0) {
    const bi = p >>> SEG_BITS;
    const within = p & SEG_MASK;
    const take = Math.min(SEG_SIZE - within, left);
    const block = arena.blocks[bi];
    for (let i = 0; i < take; i++) {
      h = (h ^ block[within + i]) >>> 0;
      h = Math.imul(h, PRIME) >>> 0;
    }
    p += take;
    left -= take;
  }
  return finalize(h);
}

function finalize(h) {
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b) >>> 0;
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35) >>> 0;
  h ^= h >>> 16;
  return h >>> 0;
}

class KeyIndex {
  constructor(expected, arena) {
    this.arena = arena;
    this.off = new Uint32Array(Math.max(16, expected | 0));
    this.len = new Uint32Array(Math.max(16, expected | 0));
    this.n = 0;
    // Load factor ~0.7 (cap >= n/0.7) keeps probe lengths short without
    // paying for a 2x-sized slot array over millions of names.
    let cap = 32;
    while (cap * 7 < expected * 10) cap *= 2;
    this._alloc(cap);
  }

  _alloc(cap) {
    this.cap = cap;
    this.mask = cap - 1;
    this.seed = cap;
    this.slots = new Uint32Array(cap);
  }

  _growRows() {
    const cap = this.off.length * 2;
    const off = new Uint32Array(cap);
    off.set(this.off);
    const len = new Uint32Array(cap);
    len.set(this.len);
    this.off = off;
    this.len = len;
  }

  _place(row) {
    const h = mixArena(this.arena, this.off[row], this.len[row], this.seed);
    let pos = h & this.mask;
    const slots = this.slots;
    while (slots[pos] !== 0) pos = (pos + 1) & this.mask;
    slots[pos] = row + 1;
  }

  _rehash(cap) {
    this._alloc(cap);
    for (let row = 0; row < this.n; row++) this._place(row);
  }

  // Lookup by query bytes (already canonical).
  get(bytes, start, end) {
    const qlen = end - start;
    let pos = mixBytes(bytes, start, end, this.seed) & this.mask;
    const slots = this.slots;
    const arena = this.arena;
    for (;;) {
      const v = slots[pos];
      if (v === 0) return -1;
      const row = v - 1;
      if (this.len[row] === qlen && arena.equals(this.off[row], qlen, bytes, start)) return row;
      pos = (pos + 1) & this.mask;
    }
  }

  // Lookup by arena span (already canonical), e.g. an alias target already
  // materialised in the arena.
  getSpan(off, len) {
    let pos = mixArena(this.arena, off, len, this.seed) & this.mask;
    const slots = this.slots;
    const arena = this.arena;
    for (;;) {
      const v = slots[pos];
      if (v === 0) return -1;
      const row = v - 1;
      if (this.len[row] === len && arena.equalsArena(this.off[row], len, off, len)) return row;
      pos = (pos + 1) & this.mask;
    }
  }

  // Insert a span that already lives in this.arena. Returns the dense row.
  insertSpan(off, len) {
    if (this.n === this.off.length) this._growRows();
    const row = this.n;
    this.off[row] = off;
    this.len[row] = len;
    this.n++;
    if (this.n * 10 > this.cap * 7) this._rehash(this.cap * 2);
    else this._place(row);
    return row;
  }
}

module.exports = { KeyIndex, mixBytes, mixArena, finalize };
