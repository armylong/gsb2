import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { StreamParser, parseFull, parseAsync, ResultAccumulator } from '../src/index.ts';

test('API: Buffer / Uint8Array / ArrayBuffer 三种字节输入等价', () => {
  const text = '<tool_call name="t" id="b">{"city":"北京😀"}</tool_call>';
  const bytes = new TextEncoder().encode(text);

  const fromBytes = parseFull(bytes);
  const fromBuffer = parseFull(Buffer.from(bytes));
  const fromArrayBuffer = parseFull(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));

  for (const r of [fromBuffer, fromArrayBuffer]) {
    assert.equal(r.toolCalls.length, 1);
    assert.deepEqual(r.toolCalls[0].params, { city: '北京😀' });
    assert.deepEqual(r.toolCalls, fromBytes.toolCalls);
  }
});

test('API: parseAsync 消费异步生成器（字符串块与字节块）', async () => {
  const full = '正文<think>思</think><tool_call name="t" id="a">{"x":1}</tool_call>尾';

  async function* stringChunks(): AsyncGenerator<string> {
    for (let i = 0; i < full.length; i += 2) yield full.slice(i, i + 2);
  }
  const r1 = await parseAsync(stringChunks());
  assert.equal(r1.content, '正文尾');
  assert.equal(r1.reasoning, '思');
  assert.deepEqual(r1.toolCalls[0].params, { x: 1 });

  async function* byteChunks(): AsyncGenerator<Uint8Array> {
    const b = new TextEncoder().encode(full);
    for (let i = 0; i < b.length; i += 3) yield b.subarray(i, i + 3);
  }
  const r2 = await parseAsync(byteChunks());
  assert.deepEqual(r2.toolCalls, r1.toolCalls);
  assert.equal(r2.content, r1.content);
});

test('API: ResultAccumulator 可手动 push/end 并复用 parser 事件', () => {
  const acc = new ResultAccumulator();
  acc.parser.on('issue', () => {}); // 确认 parser 是 EventEmitter
  acc.push('A<think>t</think>');
  acc.push('<tool_call name="x">{"k":');
  acc.push('2}</tool_call>B');
  const r = acc.end();
  assert.equal(r.content, 'AB');
  assert.equal(r.reasoning, 't');
  assert.equal(r.toolCalls[0].name, 'x');
  assert.deepEqual(r.toolCalls[0].params, { k: 2 });
});

test('API: 参数字符串 delta 在工具结束前实时到达', () => {
  const deltas: string[] = [];
  const updates: Array<{ path: (string | number)[]; value: unknown }> = [];
  let ended = false;

  const p = new StreamParser();
  p.onToolArgsDelta((_id, path, delta) => {
    if (path[0] === 'city') deltas.push(delta);
  });
  p.onToolUpdate((_id, path, value) => updates.push({ path, value }));
  p.onToolEnd(() => {
    ended = true;
  });

  p.push('<tool_call name="w" id="w1">{"city":"北');
  // 此时流尚未结束，必须已经收到部分 delta
  assert.ok(deltas.join('').startsWith('北'));
  assert.equal(ended, false);

  p.push('京","n":1}</tool_call>');
  const final = p.end();

  assert.equal(deltas.join(''), '北京');
  assert.ok(ended);
  assert.equal(final.toolCallCount, 1);
  const cityUpdate = updates.find((u) => u.path[0] === 'city');
  assert.equal(cityUpdate?.value, '北京');
});

test('API: onEvent 取消订阅后不再收到事件', () => {
  const p = new StreamParser();
  let count = 0;
  const off = p.onEvent(() => count++);
  p.push('a');
  off();
  p.push('b');
  p.end();
  assert.equal(count, 1); // 只有第一次 push 的 drain 事件
});

test('API: 连续多个 parser 实例互不干扰（序号/状态隔离）', () => {
  const input = '<tool_call name="a">{"v":1}</tool_call>';
  const r1 = parseFull(input);
  const r2 = parseFull(input);
  assert.equal(r1.toolCalls[0].callId, 'call-0');
  assert.equal(r2.toolCalls[0].callId, 'call-0');
  assert.notEqual(r1.toolCalls[0], r2.toolCalls[0]);
});
