/**
 * ResultAccumulator —— 订阅 StreamParser 的事件并归并出完整结构化结果。
 *
 * 解析器本身只做增量透传、不累积正文；需要“最终完整结果”时使用本类：
 * 它把 text/reasoning delta 拼接起来、收集工具终态与 issue。
 *
 * 同时提供 parseFull（整串一次喂入）与 parseAsync（消费异步/可迭代数据流）。
 */

import { StreamParser } from './parser.ts';
import type {
  ParserEvent,
  ParserOptions,
  ParseResult,
  StreamChunk,
  ToolCallResult,
} from './types.ts';

export class ResultAccumulator {
  readonly parser: StreamParser;

  private readonly contentParts: string[] = [];
  private readonly reasoningParts: string[] = [];
  private readonly toolCalls: ToolCallResult[] = [];
  private readonly issues: ParseResult['issues'] = [];
  private totalChars = 0;
  private readonly unsub: () => void;

  constructor(options: ParserOptions = {}) {
    this.parser = new StreamParser(options);
    this.unsub = this.parser.onEvent((ev) => this.handle(ev));
  }

  private handle(ev: ParserEvent): void {
    switch (ev.type) {
      case 'text:delta':
        this.contentParts.push(ev.text);
        break;
      case 'reasoning:delta':
        this.reasoningParts.push(ev.text);
        break;
      case 'tool:end':
        this.toolCalls.push(ev.call);
        break;
      case 'issue':
        this.issues.push(ev.issue);
        break;
      case 'finish':
        this.totalChars = ev.final.totalChars;
        break;
      default:
        break;
    }
  }

  push(chunk: StreamChunk): this {
    this.parser.push(chunk);
    return this;
  }

  end(): ParseResult {
    const final = this.parser.end();
    this.unsub();
    return {
      content: this.contentParts.join(''),
      reasoning: this.reasoningParts.join(''),
      toolCalls: this.toolCalls,
      issues: this.issues,
      totalChars: final.totalChars,
    };
  }
}

/** 一次性解析完整字符串或字节流，返回归并后的结构化结果。 */
export function parseFull(input: string | Uint8Array | ArrayBuffer, options?: ParserOptions): ParseResult {
  const acc = new ResultAccumulator(options);
  acc.push(input as StreamChunk);
  return acc.end();
}

/**
 * 消费任意可迭代 / 异步可迭代的数据块（如 Node Readable、Web ReadableStream
 * 经转换后的 async iterable），逐块喂入并返回最终结果。
 */
export async function parseAsync(
  source: AsyncIterable<StreamChunk> | Iterable<StreamChunk>,
  options?: ParserOptions,
): Promise<ParseResult> {
  const acc = new ResultAccumulator(options);
  for await (const chunk of source) {
    acc.push(chunk);
  }
  return acc.end();
}

/** 把 Node.js Readable（或任何带 Symbol.asyncIterator 的对象）转为块异步迭代器。 */
export async function* readableToChunks(
  readable: AsyncIterable<unknown> & { [Symbol.asyncIterator]?: () => AsyncIterator<unknown> },
): AsyncGenerator<StreamChunk> {
  for await (const chunk of readable) {
    yield chunk as StreamChunk;
  }
}
