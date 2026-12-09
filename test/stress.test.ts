import { test } from 'node:test';
import assert from 'node:assert/strict';
import { StreamParser } from '../src/index.ts';
import { parseChunks } from './helpers.ts';
import { splitStringByUtf8Bytes, splitStringRandom } from '../src/index.ts';

/** 生成一段可无限重复的混合单元（含中文、emoji、转义、代码块、两个工具调用）。 */
function makeUnit(i: number): string {
  return [
    `第 ${i} 段正文：比较 ${i} < ${i + 1}，伪标签 <div>${i}</div>。`,
    '```',
    `<tool_call name="fake_demo" id="fake-${i}">{"v":${i}}</tool_call>`,
    '```',
    `<think>思考单元 ${i}：中文与 😀 和 \\u4e2d，a<b。</think>`,
    `<tool_call name="work" id="work-${i}" attr="未知-${i}">`,
    `{"i":${i},"name":"任务${i}","tags":["a<b","c>d"],"meta":{"ok":true,"pad":"${'x'.repeat(256)}"}}`,
    `</tool_call>`,
    '',
  ].join('\n');
}

function makeStream(units: number): string {
  const parts: string[] = [];
  for (let i = 0; i < units; i++) parts.push(makeUnit(i));
  return parts.join('');
}

test('压力：约 1.2MB 重复混合流在多种分片下结果等价且工具数正确', () => {
  const stream = makeStream(2000); // ~1.2MB
  assert.ok(stream.length > 1_000_000);

  const baseline = parseChunks([stream]);
  assert.equal(baseline.toolCalls.length, 2000); // 每单元 1 个真实 work 工具（fake 在代码块里）
  assert.equal(baseline.issues.length, 0, baseline.issues.slice(0, 3).map((i) => i.message).join('; '));

  const t0 = Date.now();
  const byChar = parseChunks(splitStringRandom(stream, 3, 1, 9));
  const t1 = Date.now();
  assert.deepEqual(
    byChar.toolCalls.map((t) => [t.callId, t.status, t.params]),
    baseline.toolCalls.map((t) => [t.callId, t.status, t.params]),
  );
  assert.equal(byChar.content, baseline.content);
  assert.equal(byChar.reasoning, baseline.reasoning);

  const byBytes = parseChunks(splitStringByUtf8Bytes(stream, 3));
  assert.equal(byBytes.content, baseline.content);
  assert.equal(byBytes.reasoning, baseline.reasoning);
  assert.equal(byBytes.toolCalls.length, 2000);

  // 1.2MB 即使随机小块也应在数秒内完成（线性、无卡顿退化）
  assert.ok(t1 - t0 < 15_000, `随机字符分片耗时 ${t1 - t0}ms 过长`);
});

test('压力：逐字节喂入 300KB 流，解析器内部候选缓冲始终有界', () => {
  const stream = makeStream(500); // ~300KB
  const bytes = splitStringByUtf8Bytes(stream, 1);

  const parser = new StreamParser();
  let maxBuf = 0;
  let toolCount = 0;
  let textChars = 0;
  parser.onToolEnd(() => toolCount++);
  parser.onText((t) => {
    textChars += t.length;
  });
  parser.onReasoning((t) => {
    textChars += t.length;
  });

  for (const chunk of bytes) {
    parser.push(chunk);
    const buf = (parser as unknown as { buf: string }).buf;
    if (buf.length > maxBuf) maxBuf = buf.length;
    // 候选缓冲只可能保留一个标签/围栏候选（默认上限 64KB）+ 当前块残余
    assert.ok(buf.length <= 70_000, `内部缓冲膨胀到 ${buf.length}`);
  }
  const final = parser.end();
  assert.equal(final.toolCallCount, 500);
  assert.equal(toolCount, 500);
  assert.ok(maxBuf <= 70_000, `最大内部缓冲 ${maxBuf}`);
  assert.ok(textChars > 0);
});

test('压力（RUN_STRESS=1）：30MB 流解析完成且内存平稳', { skip: !process.env.RUN_STRESS }, () => {
  const units = 60_000;
  const stream = makeStream(units); // 约 33MB
  assert.ok(stream.length > 30_000_000, `生成流仅 ${stream.length} 字符`);

  const parser = new StreamParser();
  let maxBuf = 0;
  let calls = 0;
  parser.onToolEnd(() => calls++);

  const chunkSize = 4096;
  const heapSamples: number[] = [];
  const t0 = Date.now();
  for (let i = 0; i < stream.length; i += chunkSize) {
    parser.push(stream.slice(i, i + chunkSize));
    const buf = (parser as unknown as { buf: string }).buf.length;
    if (buf > maxBuf) maxBuf = buf;
    if (i % (chunkSize * 200) === 0) heapSamples.push(process.memoryUsage().heapUsed);
  }
  const final = parser.end();
  const elapsedMs = Date.now() - t0;
  console.log(
    `[stress] ${stream.length} chars in ${elapsedMs}ms (${(stream.length / 1024 / 1024 / (elapsedMs / 1000)).toFixed(1)} MiB/s), maxBuf=${maxBuf}, heapSamplesMB=${heapSamples.map((h) => Math.round(h / 1048576)).join(',')}`,
  );
  assert.equal(final.toolCallCount, units);
  assert.equal(calls, units);
  assert.equal(final.issueCount, 0, '30MB 干净混合流不应产生 issue');
  assert.ok(maxBuf < 70_000, `maxBuf=${maxBuf}`);
  // 解析核心不累积结果：最后一次堆采样不应比首次高出 300MB 以上
  // （夹具自身的 stream/parts 占用在首次采样前已存在，不计入增长）。
  const first = heapSamples[0] ?? 0;
  const last = heapSamples[heapSamples.length - 1] ?? 0;
  assert.ok(last < first + 300 * 1024 * 1024, `heap grew ${first} -> ${last}`);
});
