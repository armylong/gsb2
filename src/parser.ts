/**
 * StreamParser —— 大模型流式输出的结构化分离解析器。
 *
 * 核心保证：
 *  1. 分片无关：所有可能横跨数据块的词法候选（标签名、属性、`>`、UTF-8 多字节、
 *     代理对、JSON 转义、Markdown 围栏）都通过“保留候选后缀 + 下块重探”处理，
 *     任意粒度分片喂入，归并结果完全一致；
 *  2. 误报防护：只有命中配置标签名且标签头形态完整的 `<...>` 才被视为结构标签；
 *     普通小于号、未识别伪标签、Markdown 代码块内的任何标签形态都按正文输出；
 *  3. 畸形容错：未闭合、嵌套错乱、孤立/错配闭合、未知属性、JSON 损坏均产生
 *     issue 与降级结果，并继续处理后续片段，解析器自身不抛异常；
 *  4. 有界内存 / 线性耗时：解析器只保留当前候选后缀（≤ maxTagHead）、
 *     当前标签的 JSON 词法状态与当前字符串值；正文/思考 delta 直接透传不累积。
 *
 * 事件通过 EventEmitter 发出：`event`（ParserEvent 联合）以及
 * `text` / `reasoning` / `think-start` / `think-end` / `tool-start` /
 * `tool-args-delta` / `tool-args-update` / `tool-end` / `issue` / `finish`。
 */

import { EventEmitter } from 'node:events';
import { JsonStreamParser } from './json-stream.ts';
import {
  StreamUtf8Decoder,
  ctxAtBoundary,
  matchConfiguredTag,
  probeFence,
  probeTag,
  tagNameEquals,
} from './tag-scan.ts';
import type { LineStartCtx, ParsedTag } from './tag-scan.ts';
import type {
  Channel,
  ParserEvent,
  ParserFinal,
  ParserOptions,
  ParseIssue,
  StreamChunk,
  ToolCallResult,
  ToolStatus,
} from './types.ts';

const DEFAULT_THINK_TAGS = ['think', 'thinking'];
const DEFAULT_TOOL_TAGS = ['tool_call'];
const DEFAULT_MAX_TAG_HEAD = 65536;

type Drain = 'wait' | 'done' | 'transition';

interface ThinkFrame {
  kind: 'think';
  id: number;
  tagName: string;
  startOffset: number;
}

interface ToolFrame {
  kind: 'tool';
  index: number;
  callId: string;
  name: string;
  tagName: string;
  attributes: Record<string, string>;
  json: JsonStreamParser;
  startOffset: number;
}

type BlockFrame = ThinkFrame | ToolFrame;

interface CodeState {
  char: '`' | '~';
  run: number;
  channel: Channel;
}

type Special =
  | { at: number; kind: 'lt' }
  | { at: number; kind: 'fence'; ch: '`' | '~' };

interface ResolvedOptions {
  thinkTags: string[];
  toolTags: string[];
  caseSensitive: boolean;
  maxTagHead: number;
}

export class StreamParser extends EventEmitter {
  private readonly opts: ResolvedOptions;

  /** 当前未消费缓冲；this.base 是 buf[0] 在解码流中的全局字符偏移。 */
  private buf = '';
  private base = 0;
  /** buf[0] 之前的行首上下文，保证围栏行首判定在任意分片下一致。 */
  private lineCtx: LineStartCtx = { kind: 'start' };

  private readonly utf8 = new StreamUtf8Decoder();
  /** 字符串分片可能把 UTF-16 代理对切在两块之间，暂存孤立高代理项。 */
  private surrogate = '';

  private stack: BlockFrame[] = [];
  private code: CodeState | null = null;

  // 核心解析器只计数、不累积结果：超长流下内存与流总长无关。
  private issueCount = 0;
  private toolCallCount = 0;

  private thinkSeq = 0;
  private toolSeq = 0;
  private totalChars = 0;
  private ended = false;
  private final: ParserFinal | null = null;

  constructor(options: ParserOptions = {}) {
    super();
    this.opts = {
      thinkTags: options.thinkTags?.length ? [...options.thinkTags] : DEFAULT_THINK_TAGS,
      toolTags: options.toolTags?.length ? [...options.toolTags] : DEFAULT_TOOL_TAGS,
      caseSensitive: options.caseSensitive ?? false,
      maxTagHead: options.maxTagHead ?? DEFAULT_MAX_TAG_HEAD,
    };
  }

  // ------------------------------------------------------------- 公共 API

  /** 喂入一个数据块（字符串 / Buffer / Uint8Array / ArrayBuffer 视图）。 */
  push(chunk: StreamChunk): this {
    if (this.ended) return this;
    try {
      let text: string;
      if (typeof chunk === 'string') {
        text = this.consumeStringSurrogates(chunk);
      } else {
        text = this.utf8.push(chunk);
      }
      if (text.length > 0) {
        this.buf += text;
        this.totalChars += text.length;
      }
      this.drain();
    } catch (err) {
      // 防御性兜底：畸形输入 / 任何意外都不能让调用方收到未捕获异常。
      this.reportIssue({
        code: 'internal',
        severity: 'error',
        message: `解析过程异常，已重置当前候选缓冲并继续: ${
          err instanceof Error ? err.message : String(err)
        }`,
      });
      this.lineCtx = ctxAtBoundary(this.buf, this.buf.length, this.lineCtx);
      this.base += this.buf.length;
      this.buf = '';
    }
    return this;
  }

  /** 宣告流结束，刷出解码器/JSON 收尾，展开未闭合块，返回最终摘要。 */
  end(): ParserFinal {
    if (this.ended) return this.final as ParserFinal;
    this.ended = true;
    try {
      const tail = this.utf8.flush();
      if (tail.length > 0) {
        this.buf += tail;
        this.totalChars += tail.length;
      }
      if (this.surrogate.length > 0) {
        this.buf += this.surrogate;
        this.surrogate = '';
        this.totalChars += 1;
      }
      this.drain();
      this.finishAtEof();
    } catch (err) {
      this.reportIssue({
        code: 'internal',
        severity: 'error',
        message: `结束收尾异常已降级: ${err instanceof Error ? err.message : String(err)}`,
      });
    }

    this.final = {
      totalChars: this.totalChars,
      toolCallCount: this.toolCallCount,
      issueCount: this.issueCount,
    };
    this.dispatch({ type: 'finish', final: this.final });
    this.emit('finish', this.final);
    return this.final;
  }

  /** 订阅全部事件；返回取消订阅函数。 */
  onEvent(cb: (event: ParserEvent) => void): () => void {
    const listener = (ev: ParserEvent) => cb(ev);
    this.on('event', listener as (...args: unknown[]) => void);
    return () => this.off('event', listener as (...args: unknown[]) => void);
  }

  onText(cb: (text: string, offset: number) => void): this {
    this.on('text', cb as (...args: unknown[]) => void);
    return this;
  }

  onReasoning(cb: (text: string, offset: number) => void): this {
    this.on('reasoning', cb as (...args: unknown[]) => void);
    return this;
  }

  onToolStart(cb: (call: ToolCallResult) => void): this {
    this.on('tool-start', cb as (...args: unknown[]) => void);
    return this;
  }

  onToolArgsDelta(cb: (callId: string, path: (string | number)[], delta: string) => void): this {
    this.on('tool-args-delta', cb as (...args: unknown[]) => void);
    return this;
  }

  onToolUpdate(cb: (callId: string, path: (string | number)[], value: unknown) => void): this {
    this.on('tool-args-update', cb as (...args: unknown[]) => void);
    return this;
  }

  onToolEnd(cb: (call: ToolCallResult) => void): this {
    this.on('tool-end', cb as (...args: unknown[]) => void);
    return this;
  }

  onIssue(cb: (issue: ParseIssue) => void): this {
    this.on('issue', cb as (...args: unknown[]) => void);
    return this;
  }

  // ------------------------------------------------------------- 事件分发

  private dispatch(ev: ParserEvent): void {
    this.emit('event', ev);
    switch (ev.type) {
      case 'text:delta':
        this.emit('text', ev.text, ev.offset);
        break;
      case 'reasoning:delta':
        this.emit('reasoning', ev.text, ev.offset);
        break;
      case 'think:start':
        this.emit('think-start', ev);
        break;
      case 'think:end':
        this.emit('think-end', ev);
        break;
      case 'tool:start':
        this.emit('tool-start', ev.call);
        break;
      case 'tool:args-delta':
        this.emit('tool-args-delta', ev.callId, ev.path, ev.delta);
        break;
      case 'tool:args-update':
        this.emit('tool-args-update', ev.callId, ev.path, ev.value);
        break;
      case 'tool:end':
        this.emit('tool-end', ev.call);
        break;
      case 'issue':
        this.emit('issue', ev.issue);
        break;
      case 'finish':
        break;
    }
  }

  private reportIssue(issue: ParseIssue): void {
    this.issueCount++;
    this.dispatch({ type: 'issue', issue });
  }

  // ------------------------------------------------------------- 分片辅助

  /**
   * 处理字符串分片边界上的孤立高代理项：若本块末尾是高代理（0xD800–0xDBFF），
   * 暂存它，等下一块的低代理到达后拼接，避免把 emoji 等代理对切成乱码。
   */
  private consumeStringSurrogates(input: string): string {
    let s = this.surrogate + input;
    this.surrogate = '';
    const lastCode = s.charCodeAt(s.length - 1);
    if (lastCode >= 0xd800 && lastCode <= 0xdbff) {
      this.surrogate = s.slice(-1);
      s = s.slice(0, -1);
    }
    return s;
  }

  // ------------------------------------------------------------- 主循环

  private drain(): void {
    // 每个 drain* 方法消费当前 buf 中所有可确定的内容；
    // 遇到跨块候选返回 wait，遇到块结构切换返回 transition。
    for (;;) {
      if (this.buf.length === 0) return;
      const top = this.stack[this.stack.length - 1];
      let result: Drain;
      if (this.code) {
        result = this.drainCode(this.code.channel);
      } else if (!top) {
        result = this.drainText('content');
      } else if (top.kind === 'think') {
        result = this.drainText('reasoning');
      } else {
        result = this.drainTool(top);
      }
      if (result !== 'transition') return;
    }
  }

  private matchTagKind(name: string): 'think' | 'tool' | null {
    if (matchConfiguredTag(name, this.opts.thinkTags, this.opts.caseSensitive)) {
      return 'think';
    }
    if (matchConfiguredTag(name, this.opts.toolTags, this.opts.caseSensitive)) {
      return 'tool';
    }
    return null;
  }

  // ------------------------------------------------------------- 正文/思考扫描

  private drainText(channel: Channel): Drain {
    const s = this.buf;
    let p = 0;
    const eventType = channel === 'content' ? 'text:delta' : 'reasoning:delta';

    const emitText = (text: string, localAt: number): void => {
      if (text.length === 0) return;
      this.dispatch({ type: eventType, text, offset: this.base + localAt } as ParserEvent);
    };

    while (p < s.length) {
      const special = findNextSpecial(s, p);
      if (!special) {
        emitText(s.slice(p), p);
        this.consumeAll(s);
        return 'done';
      }
      if (special.at > p) emitText(s.slice(p, special.at), p);

      // Markdown 围栏：进入代码块后，其中的一切标签形态都按正文处理。
      if (special.kind === 'fence') {
        const fp = probeFence(s, special.at, this.lineCtx);
        if (fp.kind === 'wait') {
          this.retainFrom(special.at);
          return 'wait';
        }
        if (fp.kind === 'ordinary') {
          const len = fp.consumeLen ?? 1;
          emitText(s.slice(special.at, special.at + len), special.at);
          p = special.at + len;
          continue;
        }
        const end = fp.end ?? s.length;
        // 围栏游程恰好贴在缓冲末尾时，下一块可能继续送来反引号/波浪号，
        // 把 ```` ``` ```` 延长成 ```` `````` ````；必须等游程定型再记录 run 长度，
        // 否则分片不同会得到不同的围栏长度与闭合判定。
        const runStillGrowing =
          fp.lineEnded === false && special.at + (fp.run ?? 0) >= s.length;
        if (runStillGrowing) {
          this.retainFrom(special.at);
          return 'wait';
        }
        emitText(s.slice(special.at, end), special.at);
        this.code = { char: fp.char ?? '`', run: fp.run ?? 3, channel };
        this.advanceBuffer(end);
        return 'transition';
      }

      // '<' 标签候选
      const lt = special.at;
      const probe = probeTag(s, lt, this.opts.maxTagHead);

      if (probe.kind === 'wait') {
        this.retainFrom(lt);
        return 'wait';
      }
      if (probe.kind === 'literal') {
        emitText(probe.text, lt);
        p = lt + probe.text.length;
        continue;
      }

      const tag = probe.tag;
      const end = probe.end;

      if (tag.closing) {
        const rule = this.matchTagKind(tag.name);
        const top = this.stack[this.stack.length - 1];

        if (
          rule === 'think' &&
          top?.kind === 'think' &&
          tagNameEquals(tag.name, top.tagName, this.opts.caseSensitive)
        ) {
          this.stack.pop();
          this.dispatch({
            type: 'think:end',
            id: top.id,
            tagName: top.tagName,
            status: 'complete',
            offset: this.base + end + 1,
          });
          this.advanceBuffer(end + 1);
          return 'transition';
        }

        if (rule !== null) {
          this.reportIssue({
            code: top ? 'mismatched-close' : 'stray-closing-tag',
            severity: top ? 'error' : 'warning',
            message: top
              ? `闭合标签 </${tag.name}> 与当前未闭合的 <${top.tagName}> 不匹配，该标签按普通文本降级`
              : `闭合标签 </${tag.name}> 没有对应的开标签，已按普通文本保留`,
            tag: tag.name,
            offset: this.base + lt,
          });
        }
        // 未识别标签（如 </div>）或错配闭合：原文作为当前通道文本。
        emitText(tag.raw, lt);
        p = end + 1;
        continue;
      }

      // 开标签
      const kind = this.matchTagKind(tag.name);
      const startOffset = this.base + lt;

      if (kind === 'think') {
        if (tag.selfClosing) {
          const id = ++this.thinkSeq;
          this.dispatch({ type: 'think:start', id, tagName: tag.name, offset: startOffset });
          this.dispatch({
            type: 'think:end',
            id,
            tagName: tag.name,
            status: 'complete',
            offset: this.base + end + 1,
          });
          this.advanceBuffer(end + 1);
          return 'transition';
        }
        const id = ++this.thinkSeq;
        this.stack.push({ kind: 'think', id, tagName: tag.name, startOffset });
        this.dispatch({ type: 'think:start', id, tagName: tag.name, offset: startOffset });
        this.advanceBuffer(end + 1);
        return 'transition';
      }

      if (kind === 'tool') {
        const frame = this.createToolFrame(tag, startOffset, this.base + end + 1);
        this.dispatch({ type: 'tool:start', call: this.toStartInfo(frame) });
        if (tag.selfClosing) {
          // <tool_call .../>：没有 JSON 体，按空参数立即收尾。
          this.finishToolFrame(frame, 'close', this.base + end + 1);
          this.advanceBuffer(end + 1);
          return 'transition';
        }
        this.stack.push(frame);
        this.advanceBuffer(end + 1);
        return 'transition';
      }

      // 未识别的开标签（<div>、<foo>、伪工具名等）：整段是正文。
      emitText(tag.raw, lt);
      p = end + 1;
    }

    this.consumeAll(s);
    return 'done';
  }

  // ------------------------------------------------------------- 代码块扫描

  private drainCode(channel: Channel): Drain {
    const code = this.code as CodeState;
    const s = this.buf;
    let p = 0;
    const eventType = channel === 'content' ? 'text:delta' : 'reasoning:delta';

    const emitText = (text: string, localAt: number): void => {
      if (text.length === 0) return;
      this.dispatch({ type: eventType, text, offset: this.base + localAt } as ParserEvent);
    };

    while (p < s.length) {
      const at = s.indexOf(code.char, p);
      if (at === -1) {
        emitText(s.slice(p), p);
        this.consumeAll(s);
        return 'done';
      }
      if (at > p) emitText(s.slice(p, at), p);

      const fp = probeFence(s, at, this.lineCtx);
      if (fp.kind === 'wait') {
        this.retainFrom(at);
        return 'wait';
      }
      if (fp.kind === 'ordinary') {
        const len = fp.consumeLen ?? 1;
        emitText(s.slice(at, at + len), at);
        p = at + len;
        continue;
      }

      const end = fp.end ?? s.length;
      const looksLikeClose = fp.blank === true && (fp.run ?? 0) >= code.run;

      // 疑似闭合围栏但本行换行还没到：下一块可能带来 info 串（如 ```ts），
      // 必须保留候选等待整行，绝不能在游程刚凑齐时提前闭合（否则结果随分片变化）。
      if (looksLikeClose && fp.lineEnded === false) {
        this.retainFrom(at);
        return 'wait';
      }

      emitText(s.slice(at, end), at); // 围栏行本身仍属于正文

      if (looksLikeClose) {
        this.code = null;
        this.advanceBuffer(end);
        return 'transition';
      }
      // 带信息串或游程更短的围栏行只是代码内容。
      p = end;
    }

    this.consumeAll(s);
    return 'done';
  }

  // ------------------------------------------------------------- 工具 JSON 扫描

  private drainTool(frame: ToolFrame): Drain {
    const s = this.buf;
    let p = 0;
    let fed = 0; // s[0..fed) 已喂给 JSON 解析器

    while (p < s.length) {
      const lt = s.indexOf('<', p);
      if (lt === -1) {
        if (fed < s.length) frame.json.feed(s.slice(fed));
        this.consumeAll(s);
        return 'done';
      }
      if (lt > fed) frame.json.feed(s.slice(fed, lt));
      fed = lt;

      const probe = probeTag(s, lt, this.opts.maxTagHead);
      if (probe.kind === 'wait') {
        this.retainFrom(lt);
        return 'wait';
      }
      if (probe.kind === 'literal') {
        frame.json.feed(probe.text);
        fed = lt + probe.text.length;
        p = fed;
        continue;
      }

      const tag = probe.tag;
      const end = probe.end;
      const isOurClose =
        tag.closing &&
        tagNameEquals(tag.name, frame.tagName, this.opts.caseSensitive) &&
        !frame.json.inString;

      if (isOurClose) {
        this.finishToolFrame(frame, 'close', this.base + end + 1);
        this.stack.pop();
        this.advanceBuffer(end + 1);
        return 'transition';
      }

      // 嵌套错乱恢复：工具体的 JSON 字符串之外出现了另一个完整的结构开标签
      // （典型：前一个工具忘记闭合，直接开始了下一个 <tool_call>）。
      // 合法 JSON 中这类序列只可能出现在字符串值里（inString=true），那时仍按数据处理。
      if (!tag.closing && !frame.json.inString && this.matchTagKind(tag.name) !== null) {
        const candidateOffset = this.base + lt;
        this.retainFrom(lt); // 把候选开标签原样交回父通道重新分发（会推进 base）
        this.finishToolFrame(frame, 'nesting', candidateOffset);
        this.stack.pop();
        return 'transition';
      }

      // 其余一切（JSON 中的 `<`、字符串内的闭合形态、嵌套/错乱标签）都作为 JSON 数据。
      frame.json.feed(s.slice(lt, end + 1));
      fed = end + 1;
      p = fed;
    }

    this.consumeAll(s);
    return 'done';
  }

  private createToolFrame(
    tag: ParsedTag,
    startOffset: number,
    payloadBase: number,
  ): ToolFrame {
    const index = this.toolSeq++;
    const attrs = tag.attributes;
    // 语义属性按小写名做兜底查找（模型偶尔输出 NAME/ID 等大写属性），
    // 原始属性仍以原键名完整保留在 attributes 中。
    const attrCI = (keys: string[]): string | undefined => {
      for (const k of keys) {
        if (attrs[k] !== undefined) return attrs[k];
      }
      const lower = new Map<string, string>();
      for (const [k, v] of Object.entries(attrs)) lower.set(k.toLowerCase(), v);
      for (const k of keys) {
        const v = lower.get(k.toLowerCase());
        if (v !== undefined) return v;
      }
      return undefined;
    };
    const name =
      attrCI(['name', 'function', 'tool', 'tool_name']) ?? tag.name;
    const callId = attrCI(['id', 'call_id', 'callid']) ?? `call-${index}`;

    const json = new JsonStreamParser({
      onStringDelta: (path, delta) => {
        this.dispatch({ type: 'tool:args-delta', callId, path: path.slice(), delta });
      },
      onValue: (path, value) => {
        this.dispatch({ type: 'tool:args-update', callId, path: path.slice(), value });
      },
      onError: (issue) => {
        this.reportIssue({ ...issue, callId });
      },
    });
    json.globalBase = payloadBase;

    return {
      kind: 'tool',
      index,
      callId,
      name,
      tagName: tag.name,
      attributes: { ...attrs },
      json,
      startOffset,
    };
  }

  private toStartInfo(frame: ToolFrame): ToolCallResult {
    // tool:start 只携带开标签已知信息；params 在 tool:end 给出。
    return {
      index: frame.index,
      callId: frame.callId,
      name: frame.name,
      tagName: frame.tagName,
      attributes: { ...frame.attributes },
      params: undefined,
      status: 'streaming',
      startOffset: frame.startOffset,
    };
  }

  private finishToolFrame(
    frame: ToolFrame,
    reason: 'close' | 'eof' | 'nesting',
    endOffset?: number,
  ): void {
    const root = frame.json.end();
    let params: unknown = root === undefined ? {} : root;
    let status: ToolStatus = 'complete';
    let issue: ParseIssue | undefined;

    if (reason === 'eof') {
      issue = {
        code: 'unclosed-tool-call',
        severity: 'error',
        message: `工具调用 <${frame.tagName}>（${frame.callId}）在流结束前未闭合，已输出已解析参数`,
        callId: frame.callId,
        tag: frame.tagName,
        offset: endOffset,
      };
      this.reportIssue(issue);
      status = 'unclosed';
    } else if (reason === 'nesting') {
      issue = {
        code: 'malformed-nesting',
        severity: 'error',
        message: `工具调用 ${frame.callId} 的参数体中出现新的结构标签，判定该调用提前终止并降级，后续片段继续解析`,
        callId: frame.callId,
        tag: frame.tagName,
        offset: endOffset,
      };
      this.reportIssue(issue);
      status = 'json-error';
    }

    if (root === undefined) {
      const emptyIssue: ParseIssue = {
        code: 'empty-json',
        severity: 'warning',
        message: `工具调用 ${frame.callId} 的参数 JSON 为空，按 {} 处理`,
        callId: frame.callId,
        tag: frame.tagName,
      };
      this.reportIssue(emptyIssue);
      params = {};
      issue = issue ?? emptyIssue;
    }

    if (frame.json.issues.length > 0) {
      const first = frame.json.issues[0];
      if (reason === 'close') {
        status = 'json-error';
        issue = first;
      } else if (!issue) {
        issue = first;
      }
    }

    const result: ToolCallResult = {
      index: frame.index,
      callId: frame.callId,
      name: frame.name,
      tagName: frame.tagName,
      attributes: { ...frame.attributes },
      params,
      status,
      issue,
      startOffset: frame.startOffset,
      endOffset,
    };
    this.toolCallCount++;
    this.dispatch({ type: 'tool:end', call: result });
  }

  // ------------------------------------------------------------- EOF 收尾

  private finishAtEof(): void {
    // 1) 缓冲中残留的跨块候选（通常是被 EOF 截断的标签/围栏前缀）。
    if (this.buf.length > 0) {
      const top = this.stack[this.stack.length - 1];
      if (top?.kind === 'tool') {
        this.finishToolFrame(top, 'eof', this.base + this.buf.length);
        this.stack.pop();
      }
      const channel: Channel =
        this.code?.channel ??
        (this.stack[this.stack.length - 1]?.kind === 'think' ? 'reasoning' : 'content');
      this.flushResidual(channel);
      this.buf = '';
    }
    this.code = null;

    // 2) 展开所有仍未闭合的块（思考 / 工具）。
    while (this.stack.length > 0) {
      const top = this.stack.pop() as BlockFrame;
      if (top.kind === 'think') {
        const issue: ParseIssue = {
          code: 'unclosed-think',
          severity: 'error',
          message: `思考标签 <${top.tagName}> 在流结束前未闭合，残留内容已归入思考片段`,
          tag: top.tagName,
          offset: top.startOffset,
        };
        this.reportIssue(issue);
        this.dispatch({
          type: 'think:end',
          id: top.id,
          tagName: top.tagName,
          status: 'unclosed',
          offset: top.startOffset,
          issue,
        });
      } else {
        this.finishToolFrame(top, 'eof', this.base + this.buf.length);
      }
    }
  }

  private flushResidual(channel: Channel): void {
    const text = this.buf;
    if (text.length === 0) return;
    this.dispatch({
      type: channel === 'content' ? 'text:delta' : 'reasoning:delta',
      text,
      offset: this.base,
    });
    const nameMatch = /^<\/?([\p{L}_:][\p{L}\p{N}_.:-]*)/u.exec(text);
    if (nameMatch) {
      this.reportIssue({
        code: 'unclosed-tag',
        severity: 'warning',
        message: `流结束时存在未完成的标签片段 ${JSON.stringify(text.slice(0, 80))}，已按文本保留`,
        tag: nameMatch[1],
        offset: this.base,
      });
    }
  }

  // ------------------------------------------------------------- 缓冲偏移

  /** 保留 s[from..] 作为下一块的候选，同时推进全局偏移基址与行首上下文。 */
  private retainFrom(from: number): void {
    this.lineCtx = ctxAtBoundary(this.buf, from, this.lineCtx);
    this.buf = this.buf.slice(from);
    this.base += from;
  }

  /** 消费整个当前缓冲 s（所有字符都已确定去向），推进偏移基址并清空。 */
  private consumeAll(s: string): void {
    this.lineCtx = ctxAtBoundary(s, s.length, this.lineCtx);
    this.base += s.length;
    this.buf = '';
  }

  /** 消费 s 的前 end 个字符（end 为相对当前 buf 的下标）。 */
  private advanceBuffer(end: number): void {
    this.lineCtx = ctxAtBoundary(this.buf, end, this.lineCtx);
    this.buf = this.buf.slice(end);
    this.base += end;
  }
}

/** 找从 from 开始最早出现的 `<` 或 Markdown 围栏起始字符。 */
function findNextSpecial(s: string, from: number): Special | null {
  const lt = s.indexOf('<', from);
  const bt = s.indexOf('`', from);
  const ti = s.indexOf('~', from);

  let best = -1;
  let special: Special | null = null;

  if (lt !== -1) {
    best = lt;
    special = { at: lt, kind: 'lt' };
  }
  if (bt !== -1 && (best === -1 || bt < best)) {
    best = bt;
    special = { at: bt, kind: 'fence', ch: '`' };
  }
  if (ti !== -1 && (best === -1 || ti < best)) {
    best = ti;
    special = { at: ti, kind: 'fence', ch: '~' };
  }
  return special;
}
