/**
 * 增量 JSON 解析器（仅使用 TS / Node 标准能力，无第三方依赖）。
 *
 * 设计目标：
 *  - 任意分片边界（包括把 `中`、多字节字符或转义序列切在两块之间）都能正确拼回；
 *  - 字符串值以 delta 形式增量上报，调用方无需等待整个参数读完；
 *  - 任何语法损坏都只记录 issue 并做尽力恢复（跳到下一个 `,`/`}`/`]` 重新同步），
 *    绝不抛异常；已解析出的部分树通过 root 保留；
 *  - 工作内存只与“当前正在读的 token / 字符串值”和容器栈成正比，
 *    不会因为输入流很长而累积全部 JSON 文本。
 */

import type { JsonPath, ParseIssue } from './types.ts';

const NO_ROOT: unique symbol = Symbol('json-no-root');
type NoRoot = typeof NO_ROOT;

export interface JsonStreamHandlers {
  /** 字符串参数的增量片段（已完成转义解码），仅针对值位置的字符串。 */
  onStringDelta?: (path: JsonPath, delta: string) => void;
  /** 一个标量值或一个容器完整读取后上报。 */
  onValue?: (path: JsonPath, value: unknown) => void;
  /** 语法问题（实时上报）。 */
  onError?: (issue: ParseIssue) => void;
}

interface JsonObjectFrame {
  kind: 'object';
  container: Record<string, unknown>;
  /** 该容器自身所在的路径。 */
  path: JsonPath;
  /** 对象帧的读取阶段。 */
  phase: 'key' | 'colon' | 'value' | 'after';
  key: string | null;
}

interface JsonArrayFrame {
  kind: 'array';
  container: unknown[];
  path: JsonPath;
  phase: 'value' | 'after';
  key: null;
}

type JsonFrame = JsonObjectFrame | JsonArrayFrame;

type LexState = 'ws' | 'string' | 'number' | 'literal' | 'recover';

const JSON_NUMBER_RE = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/;

export class JsonStreamParser {
  /** 当前已构建的（可能不完整的）JSON 根；空输入时为 NO_ROOT。 */
  root: unknown | NoRoot = NO_ROOT;
  issues: ParseIssue[] = [];

  /** 已喂入本解析器的字符数（payload 内偏移）。 */
  pos = 0;
  /** payload 起点在整个解码流中的全局偏移，用于生成与分片无关的 offset。 */
  globalBase = 0;

  private handlers: JsonStreamHandlers;
  private stack: JsonFrame[] = [];
  private lex: LexState = 'ws';

  // 字符串读取状态
  private strMode: 'key' | 'value' | null = null;
  private strAcc = '';
  private strSeg = '';
  private escaped = false;
  /** 正在收集的 \uXXXX 十六进制串；null 表示不在 unicode 转义中。 */
  private unicode: string | null = null;

  // 数字 / 字面量 token 的跨块缓冲
  private token = '';
  /** 当前 word token 是否位于对象键位置（用于容忍未加引号的键）。 */
  private wordIsKey = false;

  // 错误恢复时跳过字符串内容用的引号
  private recQuote: string | null = null;

  private line = 1;
  private col = 0;

  constructor(handlers: JsonStreamHandlers = {}) {
    this.handlers = handlers;
  }

  /** 当前是否位于 JSON 字符串内部（供外层判断闭合标签是否应被当作数据）。 */
  get inString(): boolean {
    return this.lex === 'string';
  }

  /** 喂入一段 JSON 文本；永远不会抛出。 */
  feed(text: string): void {
    if (!text) return;
    try {
      for (let i = 0; i < text.length; i++) {
        const ch = text[i];
        this.pos++;
        if (ch === '\n') {
          this.line++;
          this.col = 0;
        } else {
          this.col++;
        }
        this.step(ch);
      }
      this.flushStringSegment();
    } catch (err) {
      // 最后一道防线：任何意外都不能穿透到流式主循环。
      this.record(
        'json-syntax',
        `JSON 解析内部异常已降级: ${err instanceof Error ? err.message : String(err)}`,
      );
      this.lex = 'recover';
      this.recQuote = null;
    }
  }

  /** 流结束：收尾跨块 token 与未闭合容器，返回最佳努力的根值。 */
  end(): unknown {
    try {
      this.flushStringSegment();
      if (this.lex === 'string') {
        // 未闭合字符串：把已读到的内容作为降级值保留。
        this.record('json-incomplete', 'JSON 字符串未闭合，已保留已读取内容');
        const s = this.strAcc;
        if (this.strMode === 'value') this.assignValue(s);
        this.lex = 'ws';
        this.strMode = null;
        this.strAcc = '';
      } else if (this.lex === 'number') {
        this.finishNumber(true);
      } else if (this.lex === 'literal') {
        this.finishWord(true);
      } else if (this.lex === 'recover') {
        this.lex = 'ws';
      }

      if (this.stack.length > 0) {
        this.record(
          'json-incomplete',
          `JSON 容器未闭合（剩余 ${this.stack.length} 层），已保留部分结果`,
        );
      }
    } catch (err) {
      this.record(
        'json-syntax',
        `JSON 收尾异常已降级: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    return this.root === NO_ROOT ? undefined : this.root;
  }

  // ------------------------------------------------------------------ 主分发

  private step(ch: string): void {
    if (this.lex === 'recover') return this.recoverStep(ch);
    if (this.lex === 'string') return this.stringStep(ch);
    if (this.lex === 'number') return this.numberStep(ch);
    if (this.lex === 'literal') return this.literalStep(ch);

    // lex === 'ws'：结构字符与空白
    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') return;
    if (ch === '"') return this.beginString();
    if (ch === '{') return this.beginObject();
    if (ch === '[') return this.beginArray();
    if (ch === '}') return this.closeContainer('object', ch);
    if (ch === ']') return this.closeContainer('array', ch);
    if (ch === ':') return this.expectColon();
    if (ch === ',') return this.comma();
    if (ch === '-' || (ch >= '0' && ch <= '9')) return this.beginNumber(ch);
    if (/[A-Za-z]/.test(ch)) return this.beginWord(ch);
    this.fail(`JSON 中出现非法字符 ${JSON.stringify(ch)}`);
  }

  // ------------------------------------------------------------------ 字符串

  private beginString(): void {
    const top = this.stack[this.stack.length - 1];
    this.strMode = top && top.kind === 'object' && top.phase === 'key' ? 'key' : 'value';
    this.strAcc = '';
    this.strSeg = '';
    this.escaped = false;
    this.unicode = null;
    this.lex = 'string';
  }

  private stringStep(ch: string): void {
    // 正在收集 \uXXXX
    if (this.unicode !== null) {
      if (/[0-9a-fA-F]/.test(ch)) {
        this.unicode += ch;
        if (this.unicode.length === 4) {
          this.appendDecoded(String.fromCharCode(parseInt(this.unicode, 16)));
          this.unicode = null;
        }
        return;
      }
      this.record('json-syntax', '\\u 转义后需要 4 位十六进制数');
      this.unicode = null;
      this.escaped = false;
      this.appendRawChar(ch);
      return;
    }

    if (this.escaped) {
      this.escaped = false;
      switch (ch) {
        case 'n':
          this.appendDecoded('\n');
          return;
        case 't':
          this.appendDecoded('\t');
          return;
        case 'r':
          this.appendDecoded('\r');
          return;
        case 'b':
          this.appendDecoded('\b');
          return;
        case 'f':
          this.appendDecoded('\f');
          return;
        case '"':
        case '\\':
        case '/':
          this.appendDecoded(ch);
          return;
        case 'u':
          this.unicode = '';
          return;
        default:
          this.record('json-syntax', `非法转义 \\${ch}`);
          this.appendDecoded(ch);
          return;
      }
    }

    if (ch === '\\') {
      this.escaped = true;
      return;
    }
    if (ch === '"') {
      this.endString();
      return;
    }
    this.appendRawChar(ch);
  }

  private appendRawChar(ch: string): void {
    this.strAcc += ch;
    if (this.strMode === 'value') this.strSeg += ch;
  }

  private appendDecoded(ch: string): void {
    this.strAcc += ch;
    if (this.strMode === 'value') this.strSeg += ch;
  }

  /** 把当前 feed 批次内积累的字符串片段作为 delta 发出。 */
  private flushStringSegment(): void {
    if (this.strMode === 'value' && this.strSeg.length > 0) {
      this.handlers.onStringDelta?.(this.valuePath(), this.strSeg);
      this.strSeg = '';
    }
  }

  private endString(): void {
    this.flushStringSegment();
    const value = this.strAcc;
    if (this.strMode === 'key') {
      const top = this.stack[this.stack.length - 1];
      if (top && top.kind === 'object') {
        top.key = value;
        top.phase = 'colon';
      } else {
        this.fail('对象键位置缺少对象帧');
      }
    } else {
      this.assignValue(value);
    }
    this.lex = 'ws';
    this.strMode = null;
    this.strAcc = '';
    this.strSeg = '';
    this.escaped = false;
    this.unicode = null;
  }

  // ------------------------------------------------------------------ 容器

  private beginObject(): void {
    const container: Record<string, unknown> = {};
    this.attachContainer(container);
    this.stack.push({
      kind: 'object',
      container,
      path: this.valuePath(),
      phase: 'key',
      key: null,
    });
  }

  private beginArray(): void {
    const container: unknown[] = [];
    this.attachContainer(container);
    this.stack.push({
      kind: 'array',
      container,
      path: this.valuePath(),
      phase: 'value',
      key: null,
    });
  }

  /** 容器在创建瞬间就挂到父节点上，保证中途即可读到部分树。 */
  private attachContainer(container: unknown): void {
    if (this.stack.length === 0) {
      this.root = container;
      return;
    }
    const top = this.stack[this.stack.length - 1];
    if (top.kind === 'object') {
      if (top.key === null) {
        this.fail('对象值位置缺少键');
        return;
      }
      top.container[top.key] = container;
    } else {
      top.container.push(container);
    }
  }

  private closeContainer(kind: 'object' | 'array', ch: string): void {
    const top = this.stack[this.stack.length - 1];
    if (!top || top.kind !== kind) {
      this.fail(`多余的 ${ch}，没有匹配的${kind === 'object' ? '{' : '['}`);
      this.startRecover(ch);
      return;
    }
    // 对象在“期待值”阶段直接遇到 }：形如 {"a":}，记录损坏并保留已解析部分。
    if (kind === 'object' && top.phase === 'value' && top.key !== null) {
      this.record('json-syntax', `对象键 ${JSON.stringify(top.key)} 缺少值`);
    }
    this.stack.pop();
    this.handlers.onValue?.(top.path, top.container);
    const parent = this.stack[this.stack.length - 1];
    if (parent) parent.phase = 'after';
    this.lex = 'ws';
  }

  private expectColon(): void {
    const top = this.stack[this.stack.length - 1];
    if (top && top.kind === 'object' && top.phase === 'colon') {
      top.phase = 'value';
      return;
    }
    this.fail('键之后应为冒号 ":"');
    this.startRecover();
  }

  private comma(): void {
    const top = this.stack[this.stack.length - 1];
    if (!top) {
      this.fail('根位置出现多余逗号');
      this.startRecover();
      return;
    }
    if (top.kind === 'object') {
      if (top.phase === 'after' || top.phase === 'key') {
        // 允许尾部逗号（{"a":1,}）：逗号后仍按期待键处理。
        top.phase = 'key';
        top.key = null;
      } else {
        this.fail('对象中当前位置不允许逗号');
        this.startRecover();
      }
    } else {
      if (top.phase === 'after' || top.phase === 'value') {
        top.phase = 'value';
      } else {
        this.fail('数组中当前位置不允许逗号');
        this.startRecover();
      }
    }
  }

  // ------------------------------------------------------------------ 标量 token

  private beginNumber(ch: string): void {
    this.lex = 'number';
    this.token = ch;
  }

  private numberStep(ch: string): void {
    if (/[0-9eE+\-.]/.test(ch)) {
      this.token += ch;
      return;
    }
    this.finishNumber(false);
    this.lex = 'ws';
    this.step(ch); // 终结符（逗号/括号/空白）交给结构状态重新处理
  }

  private finishNumber(atEnd: boolean): void {
    const raw = this.token;
    this.token = '';
    if (!raw) return;
    if (JSON_NUMBER_RE.test(raw)) {
      this.assignValue(Number(raw));
      return;
    }
    this.record(
      atEnd ? 'json-incomplete' : 'json-syntax',
      `非法或不完整的 JSON 数字 ${JSON.stringify(raw)}`,
    );
    const n = Number(raw);
    this.assignValue(Number.isFinite(n) ? n : raw);
  }

  private beginWord(ch: string): void {
    this.lex = 'literal';
    this.token = ch;
    const top = this.stack[this.stack.length - 1];
    // 对象期待键的位置出现裸字母，按“未加引号的键”降级处理。
    this.wordIsKey = !!(top && top.kind === 'object' && top.phase === 'key');
  }

  private literalStep(ch: string): void {
    if (/[A-Za-z]/.test(ch)) {
      this.token += ch;
      return;
    }
    this.finishWord(false);
    this.lex = 'ws';
    this.step(ch); // 终结符（逗号/括号/空白）交给结构状态重新处理
  }

  private finishWord(atEnd: boolean): void {
    const raw = this.token;
    this.token = '';
    const asKey = this.wordIsKey;
    this.wordIsKey = false;

    if (asKey) {
      this.record('json-syntax', `对象键 ${JSON.stringify(raw)} 未加引号，已按字符串键恢复`);
      const top = this.stack[this.stack.length - 1];
      if (top && top.kind === 'object') {
        top.key = raw;
        top.phase = 'colon';
      }
      return;
    }

    if (raw === 'true') return this.assignValue(true);
    if (raw === 'false') return this.assignValue(false);
    if (raw === 'null') return this.assignValue(null);
    this.record(
      atEnd ? 'json-incomplete' : 'json-syntax',
      `非法的 JSON 字面量 ${JSON.stringify(raw)}，已按原始字符串降级保留`,
    );
    this.assignValue(raw);
  }

  private assignValue(value: unknown): void {
    const path = this.valuePath();
    if (this.stack.length === 0) {
      this.root = value;
    } else {
      const top = this.stack[this.stack.length - 1];
      if (top.kind === 'object') {
        if (top.key === null) {
          this.fail('对象值缺少键');
          return;
        }
        top.container[top.key] = value;
      } else {
        top.container.push(value);
      }
      top.phase = 'after';
    }
    this.handlers.onValue?.(path, value);
  }

  /** 当前正在读取的值的路径（字符串 delta / 标量完成事件使用）。 */
  private valuePath(): JsonPath {
    const top = this.stack[this.stack.length - 1];
    if (!top) return [];
    if (top.kind === 'object') return [...top.path, top.key ?? '<missing-key>'];
    return [...top.path, top.container.length];
  }

  // ------------------------------------------------------------------ 错误恢复

  private fail(message: string): void {
    this.record('json-syntax', message);
    this.lex = 'recover';
    this.recQuote = null;
  }

  /** 结构字符触发错误后，从下一个字符开始恢复。 */
  private startRecover(_ch?: string): void {
    this.lex = 'recover';
    this.recQuote = null;
  }

  /**
   * 恢复模式：跳过损坏片段，直到遇到同层边界 `,` `}` `]`，
   * 再把该边界字符交回严格状态机，从而继续提取后续合法键值对。
   */
  private recoverStep(ch: string): void {
    if (this.recQuote !== null) {
      if (ch === '\\') return; // 粗略跳过转义的下一字符
      if (ch === this.recQuote) this.recQuote = null;
      return;
    }
    if (ch === '"') {
      this.recQuote = '"';
      return;
    }
    if (ch === ',' || ch === '}' || ch === ']') {
      this.lex = 'ws';
      this.step(ch);
    }
  }

  private record(code: ParseIssue['code'], message: string): void {
    const issue: ParseIssue = {
      code,
      severity: code === 'json-syntax' ? 'error' : 'warning',
      message,
      offset: this.globalBase + Math.max(0, this.pos - 1),
    };
    this.issues.push(issue);
    this.handlers.onError?.(issue);
  }
}
