'use strict';

// Splits a byte stream into complete physical lines. A partial tail is carried
// forward and prepended to the next chunk; bytes themselves are passed through
// untouched, so a multibyte character split at any chunk offset yields
// byte-identical lines to an unsplit import (UTF-8 decoding happens later on
// whole lines).

const LF = 10;
const CR = 13;
const BOM = [0xef, 0xbb, 0xbf];

class ByteLineStream {
  constructor(onLine, opts = {}) {
    this.onLine = onLine;
    this.lineNo = 0;
    this.pendBuf = new Uint8Array(1024); // carried partial line
    this.pendLen = 0;
    this.bomPos = 0; // how many BOM bytes have matched so far (0..3)
    this.bomDone = false;
    this.sawAny = false;
    this.onEnd = opts.onEnd || null;
  }

  _appendPending(chunk, from, to) {
    const add = to - from;
    if (add <= 0) return;
    const need = this.pendLen + add;
    if (need > this.pendBuf.length) {
      let cap = this.pendBuf.length * 2;
      while (cap < need) cap *= 2;
      const next = new Uint8Array(cap);
      next.set(this.pendBuf.subarray(0, this.pendLen));
      this.pendBuf = next;
    }
    this.pendBuf.set(chunk.subarray(from, to), this.pendLen);
    this.pendLen = need;
  }

  _emit(bytes) {
    let end = bytes.length;
    if (end > 0 && bytes[end - 1] === CR) end--;
    this.lineNo++;
    this.onLine(end === bytes.length ? bytes : bytes.subarray(0, end), this.lineNo);
  }

  write(chunk) {
    if (typeof chunk === 'string') chunk = Buffer.from(chunk, 'utf8');
    if (!chunk || chunk.length === 0) return;
    this.sawAny = true;
    let i = 0;

    // Skip a UTF-8 BOM. The three bytes may be split across chunks, so hold
    // the offset until it is decided.
    if (!this.bomDone) {
      while (this.bomPos < 3 && i < chunk.length) {
        if (chunk[i] === BOM[this.bomPos]) {
          this.bomPos++;
          i++;
          if (this.bomPos === 3) { this.bomDone = true; break; }
        } else {
          // Diverged: the held bytes are ordinary content.
          this.bomDone = true;
          this._appendPending(chunk, 0, i);
          break;
        }
      }
      if (!this.bomDone) return; // need more bytes to decide
    }

    let nl = chunk.indexOf(LF, i);
    while (nl !== -1) {
      if (this.pendLen > 0) {
        this._appendPending(chunk, i, nl);
        const line = this.pendBuf.subarray(0, this.pendLen);
        this.pendLen = 0;
        this._emit(line);
      } else {
        this._emit(chunk.subarray(i, nl));
      }
      i = nl + 1;
      nl = chunk.indexOf(LF, i);
    }
    if (i < chunk.length) this._appendPending(chunk, i, chunk.length);
  }

  end() {
    if (!this.bomDone && this.bomPos > 0) {
      // Input ended inside a would-be BOM: those bytes are content.
      const held = BOM.slice(0, this.bomPos);
      this._appendPending(Uint8Array.from(held), 0, held.length);
      this.bomPos = 0;
    }
    this.bomDone = true;
    if (this.pendLen > 0) {
      const line = this.pendBuf.subarray(0, this.pendLen);
      this.pendLen = 0;
      this._emit(line);
    }
    if (this.onEnd) this.onEnd();
  }
}

module.exports = { ByteLineStream };
