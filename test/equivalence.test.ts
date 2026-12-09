import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  splitStringByCodeUnits,
  splitStringByUtf8Bytes,
  splitStringRandom,
  splitBytesRandom,
} from '../src/index.ts';
import { parseChunks, recordEvents, concatDeltas } from './helpers.ts';
import { RICH_STREAM } from './fixture.ts';

/** 去掉与分片无关紧要的字段差异后做完整 deepEqual；这里直接全量比较。 */
function assertSameResult(actual: ReturnType<typeof parseChunks>, baseline: ReturnType<typeof parseChunks>, label: string) {
  assert.deepStrictEqual(actual.content, baseline.content, `${label}: content 不一致`);
  assert.deepStrictEqual(actual.reasoning, baseline.reasoning, `${label}: reasoning 不一致`);
  assert.deepStrictEqual(actual.toolCalls, baseline.toolCalls, `${label}: toolCalls 不一致`);
  assert.deepStrictEqual(
    actual.issues.map((i) => `${i.code}|${i.severity}|${i.tag ?? ''}|${i.callId ?? ''}`),
    baseline.issues.map((i) => `${i.code}|${i.severity}|${i.tag ?? ''}|${i.callId ?? ''}`),
    `${label}: issue 序列不一致`,
  );
}

const BASELINE = parseChunks([RICH_STREAM]);

test('切分无关性：整串 / 字符定长 / 字节定长 全部等价', () => {
  const strategies: Array<{ name: string; chunks: Array<string | Uint8Array> }> = [
    { name: 'whole-string', chunks: [RICH_STREAM] },
    { name: 'whole-bytes', chunks: [new TextEncoder().encode(RICH_STREAM)] },
    ...[1, 2, 3, 4, 7, 13, 64].map((size) => ({
      name: `char-size-${size}`,
      chunks: splitStringByCodeUnits(RICH_STREAM, size),
    })),
    ...[1, 2, 3, 5, 7, 13, 64].map((size) => ({
      name: `utf8-byte-size-${size}`,
      chunks: splitStringByUtf8Bytes(RICH_STREAM, size),
    })),
  ];

  for (const s of strategies) {
    const r = parseChunks(s.chunks);
    assertSameResult(r, BASELINE, s.name);
  }
});

test('切分无关性：大量随机粒度（字符与字节，多 seed）全部等价', () => {
  for (let seed = 1; seed <= 40; seed++) {
    const charChunks = splitStringRandom(RICH_STREAM, seed, 1, 32);
    assertSameResult(parseChunks(charChunks), BASELINE, `random-char-seed-${seed}`);

    const byteChunks = splitBytesRandom(RICH_STREAM, seed + 1000, 1, 12);
    assertSameResult(parseChunks(byteChunks), BASELINE, `random-bytes-seed-${seed}`);
  }
});

test('切分无关性：在每个字符位置切成两块都等价', () => {
  for (let i = 0; i <= RICH_STREAM.length; i++) {
    const chunks = [RICH_STREAM.slice(0, i), RICH_STREAM.slice(i)];
    const r = parseChunks(chunks);
    assertSameResult(r, BASELINE, `split-at-${i}`);
  }
});

test('切分无关性：逐字节分片（每个多字节字符都被切开）等价', () => {
  const bytes = splitStringByUtf8Bytes(RICH_STREAM, 1);
  assert.ok(bytes.length > RICH_STREAM.length); // 确实是字节粒度
  const r = parseChunks(bytes);
  assertSameResult(r, BASELINE, 'byte-by-byte');
});

test('切分无关性：每种分片下事件 delta 拼接都等于归并文本', () => {
  const chunkSets: Array<Array<string | Uint8Array>> = [
    splitStringByCodeUnits(RICH_STREAM, 1),
    splitStringByCodeUnits(RICH_STREAM, 3),
    splitStringByUtf8Bytes(RICH_STREAM, 1),
    splitBytesRandom(RICH_STREAM, 7, 1, 5),
    splitStringRandom(RICH_STREAM, 99, 1, 20),
  ];
  for (let i = 0; i < chunkSets.length; i++) {
    const { events, result } = recordEvents(chunkSets[i]);
    assert.equal(concatDeltas(events, 'text:delta'), result.content, `set-${i} content delta`);
    assert.equal(concatDeltas(events, 'reasoning:delta'), result.reasoning, `set-${i} reasoning delta`);

    // 每个工具的 args-delta 按 callId+path 拼接后等于最终参数中的字符串值
    const deltaGroups = new Map<string, string>();
    for (const ev of events) {
      if (ev.type === 'tool:args-delta') {
        const key = `${ev.callId}:${ev.path.join('/')}`;
        deltaGroups.set(key, (deltaGroups.get(key) ?? '') + ev.delta);
      }
    }
    for (const call of result.toolCalls) {
      const walk = (value: unknown, path: Array<string | number>): void => {
        if (typeof value === 'string') {
          const key = `${call.callId}:${path.join('/')}`;
          const got = deltaGroups.get(key);
          // 只有流式读取的字符串值会产生 delta；键路径上的字符串不产生。
          if (got !== undefined) assert.equal(got, value, `delta mismatch ${key}`);
        } else if (Array.isArray(value)) {
          value.forEach((v, idx) => walk(v, [...path, idx]));
        } else if (value && typeof value === 'object') {
          for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
            walk(v, [...path, k]);
          }
        }
      };
      walk(call.params, []);
    }
  }
});

test('切分无关性：畸形夹具在所有分片策略下问题码与降级结果一致', () => {
  const malformed = [
    '前文<think>思考未闭合，包含 <tool_call 半截',
    '正文<tool_call name="t1" id="c1">{"a":1, "b": BROKEN, "c":3}</tool_call>后文<tool_call name="t2" id="c2">{"ok":true}</tool_call>尾',
    '<think>a<think>嵌套思考</think>外层</think><think>未闭合',
    '<think>x</tool_call>错配闭合</think><div>伪</div>',
    '<tool_call name="bad-json" id="c3">{"x":1,,,"y":}</tool_call><tool_call name="ok" id="c4">{}</tool_call>',
  ].join('\n---\n');

  const baseline = parseChunks([malformed]);
  const strategies = [
    splitStringByCodeUnits(malformed, 1),
    splitStringByCodeUnits(malformed, 5),
    splitStringByUtf8Bytes(malformed, 1),
    splitStringByUtf8Bytes(malformed, 4),
    splitStringRandom(malformed, 123, 1, 24),
    splitBytesRandom(malformed, 456, 1, 6),
  ];
  for (let i = 0; i < strategies.length; i++) {
    const r = parseChunks(strategies[i]);
    assert.deepStrictEqual(
      r.toolCalls.map((t) => [t.callId, t.status, JSON.stringify(t.params)]),
      baseline.toolCalls.map((t) => [t.callId, t.status, JSON.stringify(t.params)]),
      `malformed strategy ${i} toolCalls`,
    );
    assert.deepStrictEqual(
      r.issues.map((i2) => i2.code),
      baseline.issues.map((i2) => i2.code),
      `malformed strategy ${i} issue codes: ${JSON.stringify(r.issues.map((x) => x.code))} vs baseline ${JSON.stringify(baseline.issues.map((x) => x.code))}`,
    );
    assert.equal(r.content, baseline.content, `malformed strategy ${i} content`);
    assert.equal(r.reasoning, baseline.reasoning, `malformed strategy ${i} reasoning`);
  }
});
