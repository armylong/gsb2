/**
 * 增量 UTF-8 行拆分器（双区缓冲模型）。
 *
 * 缓冲布局：[ origin 区（上一个流的残段，可选） | current 区（本流字节） ]
 *
 * 关键性质：
 * - 以原始字节为工作单位，位置全部按字节累计；
 * - 只有遇到 '\n'（0x0A，不会出现在 UTF-8 多字节序列内部）才产出一行，
 *   因此尾部半条引用、被切断的多字节字符原样留在缓冲里，
 *   下一个 chunk（甚至下一个流）到达后无缝拼接；
 * - 半成品不做任何解码，成品行才解码；
 * - 行号由「区域首行号 + 区域内换行数」推导，与压缩次数无关，
 *   因而任意字节切分产生的位置完全一致；
 * - 行首落在哪个区，位置（stream/行号/偏移）就属于那个区；
 *   跨两区拼接而成的第一行归属 origin 侧。
 */

import { TextDecoder } from 'node:util';

export interface RawLine {
  bytes: Uint8Array;
  globalOffset: number;
  streamOffset: number;
  stream: string;
  lineNo: number;
}

export interface IncompleteTail {
  bytes: Uint8Array;
  text: string;
  globalOffset: number;
  streamOffset: number;
  stream: string;
  lineNo: number;
}

const LF = 0x0a;
const CR = 0x0d;

interface Region {
  stream: string;
  /** 区首字节的全局偏移（随 compact 平移） */
  globalStart: number;
  /** 区首字节在其流内的偏移（随 compact 平移） */
  streamStart: number;
  /** 区首字节所在的行号（固定，不随压缩改变；区域内换行用计数推导） */
  firstLineNo: number;
  /** 区当前长度（字节） */
  length: number;
}

export class Utf8LineSplitter {
  private buf = new Uint8Array(1024);
  private len = 0;
  private origin: Region | null = null;
  private current: Region;
  private readonly decoder = new TextDecoder('utf-8');

  constructor(stream: string, currentGlobalStart: number) {
    this.current = { stream, globalStart: currentGlobalStart, streamStart: 0, firstLineNo: 1, length: 0 };
  }

  get bufferedBytes(): number {
    return this.len;
  }

  pushBytes(chunk: Uint8Array): void {
    this.ensureCapacity(this.len + chunk.length);
    this.buf.set(chunk, this.len);
    this.len += chunk.length;
    this.current.length += chunk.length;
  }

  /** 把上一个流的残段拼接到缓冲最前面（只能在 current 区为空时调用一次） */
  prependTail(tail: IncompleteTail): void {
    if (this.current.length !== 0 || this.origin !== null) {
      throw new Error('prependTail 只能在空缓冲上调用一次');
    }
    this.ensureCapacity(tail.bytes.length);
    this.buf.set(tail.bytes, 0);
    this.len = tail.bytes.length;
    this.origin = {
      stream: tail.stream,
      globalStart: tail.globalOffset,
      streamStart: tail.streamOffset,
      firstLineNo: tail.lineNo,
      length: tail.bytes.length,
    };
    // current 区紧跟 origin 之后；其首字节全局偏移由 origin 末端决定
    this.current.globalStart = tail.globalOffset + tail.bytes.length;
    this.current.firstLineNo = 1;
  }

  drainLines(): RawLine[] {
    const out: RawLine[] = [];
    let lineStart = 0;
    for (let i = 0; i < this.len; i++) {
      if (this.buf[i] !== LF) continue;
      let end = i;
      if (end > lineStart && this.buf[end - 1] === CR) end -= 1;
      out.push(this.makeLine(lineStart, end));
      lineStart = i + 1;
    }
    if (lineStart > 0) this.compact(lineStart);
    return out;
  }

  /** 流结束：返回未完成的半条记录（可能正结束在多字节字符中间），返回拷贝 */
  flush(): IncompleteTail | null {
    if (this.len === 0) return null;
    const r = this.regionAt(0);
    const base = this.regionBase(r);
    const tail: IncompleteTail = {
      bytes: this.buf.slice(0, this.len),
      text: this.decoder.decode(this.buf.subarray(0, this.len)),
      globalOffset: r.globalStart - base,
      streamOffset: r.streamStart - base,
      stream: r.stream,
      lineNo: r.firstLineNo,
    };
    this.len = 0;
    this.origin = null;
    this.current.length = 0;
    return tail;
  }

  private makeLine(start: number, end: number): RawLine {
    const r = this.regionAt(start);
    const base = this.regionBase(r);
    const offsetInRegion = start - base;
    // 区域起点到本行首之间出现的换行数 = 本行相对区域首行的偏移
    const newlinesBefore = this.countLf(base, start);
    return {
      bytes: this.buf.slice(start, end),
      globalOffset: r.globalStart + offsetInRegion,
      streamOffset: r.streamStart + offsetInRegion,
      stream: r.stream,
      lineNo: r.firstLineNo + newlinesBefore,
    };
  }

  private regionBase(r: Region): number {
    return r === this.origin ? 0 : this.origin?.length ?? 0;
  }

  private regionAt(bufOffset: number): Region {
    if (this.origin && bufOffset < this.origin.length) return this.origin;
    return this.current;
  }

  private compact(consumedUpTo: number): void {
    // 先基于压缩前的缓冲计算被消费的换行数（按区域）
    const originLen = this.origin?.length ?? 0;
    const originCut = Math.min(consumedUpTo, originLen);
    const currentCut = Math.max(0, consumedUpTo - originLen);
    const originLf = this.countLf(0, originCut);
    const currentLf = this.countLf(originLen, originLen + currentCut);

    const leftover = this.len - consumedUpTo;
    if (leftover > 0) this.buf.copyWithin(0, consumedUpTo, this.len);
    this.len = leftover;

    if (this.origin && consumedUpTo < this.origin.length) {
      // 仅消费了 origin 的前部；origin 残段仍在缓冲头部，平移字节坐标，
      // 首行号按被消费的换行数推进（之后区域内计数自然接续）。
      this.shiftRegion(this.origin, consumedUpTo, originLf);
      return;
    }
    // origin 已被完整消费，残段全部属于 current
    if (this.origin) {
      this.current.firstLineNo = 1;
      this.current.globalStart = this.origin.globalStart + this.origin.length;
    }
    this.origin = null;
    if (currentCut > 0) this.shiftRegion(this.current, currentCut, currentLf);
  }

  /** 区域切掉前 cutBytes 字节（其中含 cutLf 个换行），平移坐标与首行号 */
  private shiftRegion(r: Region, cutBytes: number, cutLf: number): void {
    r.globalStart += cutBytes;
    r.streamStart += cutBytes;
    r.firstLineNo += cutLf;
    r.length -= cutBytes;
  }

  private countLf(from: number, to: number): number {
    let n = 0;
    for (let i = Math.max(0, from); i < to; i++) if (this.buf[i] === LF) n++;
    return n;
  }

  private ensureCapacity(needed: number): void {
    if (needed <= this.buf.length) return;
    let cap = this.buf.length;
    while (cap < needed) cap *= 2;
    const grown = new Uint8Array(cap);
    grown.set(this.buf.subarray(0, this.len));
    this.buf = grown;
  }
}
