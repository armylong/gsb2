import { StreamParser, ResultAccumulator } from '../src/index.ts';
import type { ParserEvent, ParserOptions, ParseResult, StreamChunk } from '../src/index.ts';

/** 用指定分片序列喂入并返回归并结果。 */
export function parseChunks(chunks: StreamChunk[], options?: ParserOptions): ParseResult {
  const acc = new ResultAccumulator(options);
  for (const chunk of chunks) acc.push(chunk);
  return acc.end();
}

/** 记录全部事件的解析过程（用于事件顺序 / delta 拼接校验）。 */
export function recordEvents(
  chunks: StreamChunk[],
  options?: ParserOptions,
): { events: ParserEvent[]; result: ParseResult } {
  const parser = new StreamParser(options);
  const events: ParserEvent[] = [];
  parser.onEvent((ev) => events.push(ev));
  for (const chunk of chunks) parser.push(chunk);
  parser.end();

  const result = parseChunks(chunks, options);
  return { events, result };
}

/** 把字符串按固定字符块切成字符串数组。 */
export function charChunks(text: string, size: number): string[] {
  const out: string[] = [];
  for (let i = 0; i < text.length; i += size) out.push(text.slice(i, i + size));
  return out;
}

/** 统计某类事件的拼接文本。 */
export function concatDeltas(events: ParserEvent[], type: 'text:delta' | 'reasoning:delta'): string {
  let out = '';
  for (const ev of events) if (ev.type === type) out += ev.text;
  return out;
}

/** 从事件流中提取工具事件序列概要。 */
export function toolEventSequence(events: ParserEvent[]): string[] {
  const seq: string[] = [];
  for (const ev of events) {
    if (ev.type === 'tool:start') seq.push(`start:${ev.call.callId}`);
    else if (ev.type === 'tool:end') seq.push(`end:${ev.call.callId}:${ev.call.status}`);
    else if (ev.type === 'tool:args-delta') seq.push(`delta:${ev.callId}:${ev.path.join('.')}`);
    else if (ev.type === 'tool:args-update') seq.push(`update:${ev.callId}:${ev.path.join('.')}`);
  }
  return seq;
}
