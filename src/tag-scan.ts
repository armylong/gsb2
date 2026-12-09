/**
 * XML 风格标签的底层扫描与解析。
 *
 * 这里只做“在一个可能被任意切断的缓冲尾部识别标签候选”的纯函数：
 *  - 候选不完整（还没看到 `>`、名字只读了一半、属性引号未闭合）时返回 wait，
 *    由上层保留候选前缀，等下一块到达后重新探测；
 *  - 明显不是标签的 `<`（如 `a < b`、`< 3`、`<<`）立即按普通文本消费；
 *  - 标签头部扫描尊重单/双引号，属性值里的 `>` 不会提前结束标签；
 *  - 标签头部长度有上限，超长候选降级为普通文本，保证有界内存。
 */

import type { StreamChunk } from './types.ts';

export interface ParsedTag {
  /** 是否为闭合标签 `</name>`。 */
  closing: boolean;
  /** 是否为自闭合标签 `<name .../>`。 */
  selfClosing: boolean;
  /** 标签名原文（保留大小写）。 */
  name: string;
  /** 解析出的属性（含未知属性，顺序保留在 attrOrder）。 */
  attributes: Record<string, string>;
  attrOrder: string[];
  /** 标签原始文本（含尖括号）。 */
  raw: string;
}

export type ProbeResult =
  /** 候选尚不完整，需要保留从 lt 开始的后缀等待更多数据。 */
  | { kind: 'wait' }
  /** 从 lt 开始的一段应按普通文本消费（text 即该段原文）。 */
  | { kind: 'literal'; text: string }
  /** 找到完整标签；end 是 `>` 在传入字符串中的下标。 */
  | { kind: 'tag'; end: number; tag: ParsedTag };

const NAME_START_RE = /[\p{L}_:]/u;
const NAME_CHAR_RE = /[\p{L}\p{N}_.:\-]/u;
const ATTR_NAME_RE = /[^\s=/>"']/u;

/** 判断字符是否可作为 XML 风格标签名首字符（含 Unicode 字母）。 */
export function isNameStart(ch: string | undefined): boolean {
  return ch !== undefined && NAME_START_RE.test(ch);
}

function isNameChar(ch: string): boolean {
  return NAME_CHAR_RE.test(ch);
}

const ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
};

/** 解码 XML 实体（五种标准实体 + 十进制/十六进制数字实体）；未知实体原样保留。 */
export function decodeEntities(input: string): string {
  if (input.indexOf('&') === -1) return input;
  return input.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z][a-zA-Z0-9]*);/g, (whole, body: string) => {
    if (body[0] === '#') {
      const code =
        body[1] === 'x' || body[1] === 'X'
          ? parseInt(body.slice(2), 16)
          : parseInt(body.slice(1), 10);
      if (Number.isFinite(code) && code >= 0 && code <= 0x10ffff) {
        try {
          return String.fromCodePoint(code);
        } catch {
          return whole;
        }
      }
      return whole;
    }
    return ENTITIES[body] ?? whole;
  });
}

/**
 * 从 raw（形如 `<name a="b">` 或 `</name>`）解析标签结构。
 * 对畸形属性采取尽力解析：能读多少读多少，绝不抛异常。
 */
export function parseTagRaw(raw: string): ParsedTag | null {
  if (raw.length < 2 || raw[0] !== '<' || raw[raw.length - 1] !== '>') return null;
  let p = 1;
  let closing = false;
  if (raw[p] === '/') {
    closing = true;
    p++;
  }
  const nameStart = p;
  while (p < raw.length && isNameChar(raw[p])) p++;
  if (p === nameStart) return null;
  const name = raw.slice(nameStart, p);

  const attributes: Record<string, string> = {};
  const attrOrder: string[] = [];
  let selfClosing = false;
  const bodyEnd = raw.length - 1; // 去掉结尾 '>'

  while (p < bodyEnd) {
    while (p < bodyEnd && /\s/.test(raw[p])) p++;
    if (p >= bodyEnd) break;

    if (raw[p] === '/') {
      selfClosing = true;
      p++;
      continue;
    }

    const attrStart = p;
    while (p < bodyEnd && ATTR_NAME_RE.test(raw[p])) p++;
    const attrName = raw.slice(attrStart, p);
    if (attrName.length === 0) {
      // 无法识别的杂散字符（如孤立的 '?'），跳过一个字符继续。
      p++;
      continue;
    }

    while (p < bodyEnd && /\s/.test(raw[p])) p++;
    let value: string | boolean = true;
    if (raw[p] === '=') {
      p++;
      while (p < bodyEnd && /\s/.test(raw[p])) p++;
      if (raw[p] === '"' || raw[p] === "'") {
        const quote = raw[p];
        p++;
        const valueStart = p;
        while (p < bodyEnd && raw[p] !== quote) p++;
        value = decodeEntities(raw.slice(valueStart, p));
        if (p < bodyEnd) p++; // 越过闭合引号
      } else {
        const valueStart = p;
        while (
          p < bodyEnd &&
          !/\s/.test(raw[p]) &&
          raw[p] !== '>' &&
          raw[p] !== '/'
        ) {
          p++;
        }
        value = decodeEntities(raw.slice(valueStart, p));
      }
    }

    if (!(attrName in attributes)) attrOrder.push(attrName);
    attributes[attrName] = typeof value === 'boolean' ? 'true' : value;
  }

  return { closing, selfClosing, name, attributes, attrOrder, raw };
}

type HeadEnd =
  | { status: 'end'; end: number }
  | { status: 'wait' }
  | { status: 'tooLong' }
  | { status: 'nestedLt'; at: number };

/**
 * 扫描标签头部的结束 `>`，尊重引号；超过 maxHead 判定过长。
 * 标签头内部（引号外）若出现另一个 `<`，说明起点候选本身畸形
 * （典型：正文 `a<b。</think>` 中第一个 `<` 的“闭合 >”其实属于后面的
 * 真正闭标签），返回 nestedLt 让上层只消费第一个 `<`，避免吞掉后续真标签。
 */
function findHeadEnd(s: string, lt: number, maxHead: number): HeadEnd {
  let quote: '"' | "'" | null = null;
  for (let j = lt + 1; j < s.length; j++) {
    // 长度上限优先于引号状态：防止超长引号属性把候选缓冲无限撑大。
    if (j - lt > maxHead) return { status: 'tooLong' };
    const c = s[j];
    if (quote !== null) {
      if (c === quote) quote = null;
      continue;
    }
    if (c === '"' || c === "'") {
      quote = c;
      continue;
    }
    if (c === '<') return { status: 'nestedLt', at: j };
    if (c === '>') return { status: 'end', end: j };
  }
  return { status: 'wait' };
}

/**
 * 探测 s[lt] 处的 `<` 候选。
 * 调用方保证 s[lt] === '<'。
 */
export function probeTag(s: string, lt: number, maxHead: number): ProbeResult {
  if (lt + 1 >= s.length) return { kind: 'wait' };

  const c1 = s[lt + 1];
  let namePos = lt + 1;
  let closing = false;

  if (c1 === '/') {
    closing = true;
    namePos = lt + 2;
    if (namePos >= s.length) return { kind: 'wait' };
    if (!isNameStart(s[namePos])) return { kind: 'literal', text: '<' };
  } else if (!isNameStart(c1)) {
    // `< `、`<3`、`<<`、`<.` 等都不是标签起点。
    return { kind: 'literal', text: '<' };
  }

  const head = findHeadEnd(s, lt, maxHead);
  if (head.status === 'wait') return { kind: 'wait' };
  if (head.status === 'tooLong') {
    // 超长候选：整段当前后缀按普通文本降级，避免内存随畸形输入增长。
    return { kind: 'literal', text: s.slice(lt) };
  }
  if (head.status === 'nestedLt') {
    // 候选头里又出现 `<`：第一个 `<` 不是标签起点，只消费它本身，
    // 让紧随其后的真正标签候选在下一轮被独立探测。
    return { kind: 'literal', text: '<' };
  }

  const end = head.end;
  const raw = s.slice(lt, end + 1);
  const tag = parseTagRaw(raw);
  if (!tag) return { kind: 'literal', text: raw };
  // parseTagRaw 自身也会判断 closing；以探测路径为准保持一致。
  tag.closing = closing || tag.closing;
  return { kind: 'tag', end, tag };
}

/** 标签名相等性比较（受大小写选项控制）。 */
export function tagNameEquals(a: string, b: string, caseSensitive: boolean): boolean {
  return caseSensitive ? a === b : a.toLowerCase() === b.toLowerCase();
}

/** 实际标签名是否命中配置的标签名列表。 */
export function matchConfiguredTag(
  actual: string,
  wanted: readonly string[],
  caseSensitive: boolean,
): boolean {
  for (const w of wanted) {
    if (tagNameEquals(actual, w, caseSensitive)) return true;
  }
  return false;
}

/**
 * 缓冲起点之前的行首上下文（跨缓冲压缩边界传递）。
 * 分片极细时，候选位置可能就在新缓冲的下标 0，其前面的字符已被消费压缩，
 * 仅靠当前缓冲无法判断它是否位于行首，需要解析器把该上下文带过来。
 */
export type LineStartCtx =
  | { kind: 'start' }
  | { kind: 'indent'; count: number }
  | { kind: 'text' };

/**
 * 判断位置 at 是否处于一行的起始（允许至多 4 个空格/制表符的缩进）。
 * 向后扫描在当前缓冲内进行；若扫到缓冲起点仍未遇到换行/非空白字符，
 * 则结合跨边界的 ctx 判定。
 */
export function lineStartAt(s: string, at: number, ctx: LineStartCtx = { kind: 'start' }): boolean {
  let i = at - 1;
  let indent = 0;
  while (i >= 0 && (s[i] === ' ' || s[i] === '\t')) {
    indent++;
    i--;
  }
  if (i >= 0) {
    if (s[i] === '\n') return indent <= 4;
    return false; // 同一行内遇到了普通字符
  }
  // 扫描越过了当前缓冲起点
  if (ctx.kind === 'start') return true;
  if (ctx.kind === 'indent') return indent + ctx.count <= 4;
  return false;
}

/** 兼容旧调用的无跨块上下文版本（假设缓冲起点即流/行首）。 */
export function isLineStart(s: string, at: number): boolean {
  return lineStartAt(s, at, { kind: 'start' });
}

/**
 * 计算“新缓冲从位置 pos 开始”时，新缓冲起点之前的行首上下文。
 * pos 通常是压缩后新后缀在旧缓冲中的下标（也可传 s.length 表示缓冲之后）。
 */
export function ctxAtBoundary(s: string, pos: number, prev: LineStartCtx): LineStartCtx {
  let i = pos - 1;
  let indent = 0;
  while (i >= 0 && (s[i] === ' ' || s[i] === '\t')) {
    indent++;
    i--;
  }
  if (i >= 0) {
    if (s[i] === '\n') return { kind: 'indent', count: indent };
    return { kind: 'text' };
  }
  // 行前缀一直延伸到旧缓冲起点之外，合并旧上下文
  if (prev.kind === 'text') return { kind: 'text' };
  if (prev.kind === 'start') return { kind: 'indent', count: indent };
  return { kind: 'indent', count: prev.count + indent };
}

export interface FenceProbe {
  kind: 'wait' | 'ordinary' | 'fence';
  /** ordinary：应按文本消费的长度；fence：整行（含行尾换行）结束下标。 */
  consumeLen?: number;
  end?: number;
  run?: number;
  char?: '`' | '~';
  /** 围栏行去掉标记后的内容是否为空白（闭合围栏要求为空）。 */
  blank?: boolean;
  /** 当前缓冲内是否已看到该行的换行（false 时行尾可能还会到达，闭合判定需等待）。 */
  lineEnded?: boolean;
}

/**
 * 探测 s[at] 处的 Markdown 围栏标记（``` 或 ~~~）。
 * 分片切断围栏游程时返回 wait，由上层保留候选。
 * ctx 为缓冲起点的跨边界行首上下文（见 lineStartAt）。
 */
export function probeFence(s: string, at: number, ctx: LineStartCtx = { kind: 'start' }): FenceProbe {
  const c = s[at];
  if (c !== '`' && c !== '~') return { kind: 'ordinary', consumeLen: 1 };
  if (!lineStartAt(s, at, ctx)) return { kind: 'ordinary', consumeLen: 1 };

  let run = 0;
  while (at + run < s.length && s[at + run] === c) run++;

  if (run < 3) {
    // 游程不足 3 且正好贴在缓冲末尾：可能是被切块的围栏前缀。
    if (at + run >= s.length) return { kind: 'wait' };
    return { kind: 'ordinary', consumeLen: run };
  }

  const nl = s.indexOf('\n', at + run);
  const lineEnded = nl !== -1;
  const lineEnd = lineEnded ? nl + 1 : s.length;
  const rest = s.slice(at + run, lineEnded ? nl : s.length);
  return {
    kind: 'fence',
    end: lineEnd,
    run,
    char: c,
    blank: rest.trim().length === 0,
    lineEnded,
  };
}

// ---------------------------------------------------------------- 字节解码

/**
 * 有状态 UTF-8 解码器：Buffer/Uint8Array 可能在多字节字符中间被切开，
 * TextDecoder 的 stream 模式会把不完整尾字节留到下一块。
 */
export class StreamUtf8Decoder {
  private decoder: TextDecoder | null = null;

  push(chunk: Exclude<StreamChunk, string>): string {
    if (!this.decoder) this.decoder = new TextDecoder('utf-8');
    return this.decoder.decode(toUint8Array(chunk), { stream: true });
  }

  flush(): string {
    return this.decoder ? this.decoder.decode() : '';
  }
}

function toUint8Array(chunk: Exclude<StreamChunk, string>): Uint8Array {
  if (chunk instanceof Uint8Array) return chunk;
  if (chunk instanceof ArrayBuffer) return new Uint8Array(chunk);
  // ArrayBufferView（DataView 等）
  return new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength);
}

// ---------------------------------------------------------------- 分片工具

/** 按 UTF-16 码元长度切分字符串（用于测试任意字符粒度分片）。 */
export function splitStringByCodeUnits(text: string, size: number): string[] {
  const out: string[] = [];
  for (let i = 0; i < text.length; i += size) out.push(text.slice(i, i + size));
  return out;
}

/** 按 UTF-8 字节长度切分（会在多字节字符中间切开，专门考验解码器）。 */
export function splitStringByUtf8Bytes(text: string, size: number): Uint8Array[] {
  const bytes = new TextEncoder().encode(text);
  const out: Uint8Array[] = [];
  for (let i = 0; i < bytes.length; i += size) {
    out.push(bytes.subarray(i, Math.min(i + size, bytes.length)));
  }
  return out;
}

/** 可复现的伪随机数生成器（mulberry32）。 */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 按随机码元粒度切分字符串。 */
export function splitStringRandom(
  text: string,
  seed: number,
  minSize = 1,
  maxSize = 16,
): string[] {
  const rnd = mulberry32(seed);
  const out: string[] = [];
  let i = 0;
  while (i < text.length) {
    const size = minSize + Math.floor(rnd() * (maxSize - minSize + 1));
    out.push(text.slice(i, Math.min(text.length, i + size)));
    i += size;
  }
  return out;
}

/** 按随机 UTF-8 字节粒度切分。 */
export function splitBytesRandom(
  text: string,
  seed: number,
  minSize = 1,
  maxSize = 8,
): Uint8Array[] {
  const bytes = new TextEncoder().encode(text);
  const rnd = mulberry32(seed);
  const out: Uint8Array[] = [];
  let i = 0;
  while (i < bytes.length) {
    const size = minSize + Math.floor(rnd() * (maxSize - minSize + 1));
    out.push(bytes.subarray(i, Math.min(bytes.length, i + size)));
    i += size;
  }
  return out;
}
