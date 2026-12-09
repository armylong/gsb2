/**
 * stream-llm-xml-parser —— 大模型流式输出（正文 / 思考 / XML 风格工具调用）
 * 的分片无关解析模块。仅依赖 TypeScript 与 Node 标准运行环境。
 *
 * 快速上手：
 *
 * ```ts
 * import { StreamParser, ResultAccumulator, parseFull } from './src/index.ts';
 *
 * // 方式一：事件驱动，边到边处理（内存有界）
 * const parser = new StreamParser();
 * parser.onText((text) => process.stdout.write(text));
 * parser.onReasoning((text) => console.error('[思考]', text));
 * parser.onToolArgsDelta((id, path, delta) => console.log(id, path, delta));
 * parser.onToolEnd((call) => console.log(call.name, call.params, call.status));
 * for (const chunk of upstreamChunks) parser.push(chunk);
 * const summary = parser.end();
 *
 * // 方式二：直接拿到归并结果
 * const result = parseFull(fullStreamText);
 * ```
 */

export { StreamParser } from './parser.ts';
export { JsonStreamParser } from './json-stream.ts';
export { ResultAccumulator, parseFull, parseAsync, readableToChunks } from './accumulator.ts';
export {
  StreamUtf8Decoder,
  probeTag,
  probeFence,
  parseTagRaw,
  decodeEntities,
  tagNameEquals,
  matchConfiguredTag,
  isLineStart,
  splitStringByCodeUnits,
  splitStringByUtf8Bytes,
  splitStringRandom,
  splitBytesRandom,
  mulberry32,
} from './tag-scan.ts';

export type {
  Channel,
  JsonPath,
  PathSegment,
  IssueCode,
  Severity,
  ParseIssue,
  ToolStatus,
  ToolCallResult,
  ParserEvent,
  ParserFinal,
  ParserOptions,
  ParseResult,
  StreamChunk,
} from './types.ts';
