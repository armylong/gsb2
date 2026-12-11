/**
 * 行级词法分析：在原始字节上切 token，保留每个 token 的字节位置。
 *
 * 词法：
 * - 空白（空格/制表符）分隔；`->` 与 `=` 是独立符号；
 * - 双引号字符串支持 \\n \\t \\" \\\\ \\xHH 转义；
 * - `#` 起始（前面须是空白或行首）到行尾为注释；
 * - 其余为裸 token。
 */

import { TextDecoder } from 'node:util';

export interface Token {
  text: string;
  /** 相对行首的字节偏移 */
  byteOffset: number;
  /** 字节长度（按原始字节，不是解码后的字符数） */
  byteLength: number;
}

const SPACE = 0x20;
const TAB = 0x09;
const HASH = 0x23;
const QUOTE = 0x22;
const EQ = 0x3d;
const MINUS = 0x2d;
const GT = 0x3e;
const BACKSLASH = 0x5c;
const CR = 0x0d;

function isWhitespace(b: number): boolean {
  return b === SPACE || b === TAB || b === CR;
}

export class LineTokenizer {
  private readonly decoder = new TextDecoder('utf-8');

  tokenize(bytes: Uint8Array): Token[] {
    const tokens: Token[] = [];
    let i = 0;
    const n = bytes.length;
    // 是否位于 token 之间的空白区（含行首）。
    // 只有空白区中的 # 才开始注释；token 内部的 #（如 d1#entry:X）由
    // 裸 token 内层循环保护，仍是普通字符。
    let atBoundary = true;

    while (i < n) {
      const b = bytes[i]!;
      if (isWhitespace(b)) {
        i++;
        atBoundary = true;
        continue;
      }
      if (b === HASH && atBoundary) {
        // 注释直到行尾
        break;
      }
      if (b === EQ) {
        tokens.push({ text: '=', byteOffset: i, byteLength: 1 });
        i++;
        atBoundary = true;
        continue;
      }
      if (b === MINUS && bytes[i + 1] === GT) {
        tokens.push({ text: '->', byteOffset: i, byteLength: 2 });
        i += 2;
        atBoundary = true;
        continue;
      }
      const start = i;
      if (b === QUOTE) {
        i++; // 跳过开引号
        const raw: number[] = [];
        let closed = false;
        while (i < n) {
          const c = bytes[i]!;
          if (c === QUOTE) {
            i++;
            closed = true;
            break;
          }
          if (c === BACKSLASH && i + 1 < n) {
            const esc = bytes[i + 1]!;
            if (esc === 0x6e /* n */) raw.push(0x0a);
            else if (esc === 0x74 /* t */) raw.push(0x09);
            else if (esc === QUOTE) raw.push(QUOTE);
            else if (esc === BACKSLASH) raw.push(BACKSLASH);
            else if (esc === 0x78 /* x */ && i + 3 < n) {
              const hex = this.decoder.decode(bytes.subarray(i + 2, i + 4));
              const code = Number.parseInt(hex, 16);
              if (!Number.isNaN(code)) raw.push(code & 0xff);
              else raw.push(esc);
              i += 2;
            } else raw.push(esc);
            i += 2;
            continue;
          }
          raw.push(c);
          i++;
        }
        if (!closed) {
          throw new ParseError('未闭合的引号字符串', start, i - start);
        }
        tokens.push({
          text: this.decoder.decode(Uint8Array.from(raw)),
          byteOffset: start,
          byteLength: i - start,
        });
        atBoundary = false;
      } else {
        while (i < n) {
          const c = bytes[i]!;
          // token 内部的 # 与 : 都是普通字符（限定名 d1#entry:X 需要）
          if (isWhitespace(c) || c === EQ) break;
          if (c === MINUS && bytes[i + 1] === GT) break;
          i++;
        }
        tokens.push({
          text: this.decoder.decode(bytes.subarray(start, i)),
          byteOffset: start,
          byteLength: i - start,
        });
        atBoundary = false;
      }
    }
    return tokens;
  }
}

export class ParseError extends Error {
  readonly tokenOffset: number;
  readonly tokenLength: number;

  constructor(message: string, tokenOffset: number, tokenLength: number) {
    super(message);
    this.name = 'ParseError';
    this.tokenOffset = tokenOffset;
    this.tokenLength = tokenLength;
  }
}
