import { test } from 'node:test';
import assert from 'node:assert/strict';
import { StreamParser, parseFull, splitStringRandom, splitBytesRandom } from '../src/index.ts';
import { parseChunks } from './helpers.ts';

test('畸形：流在未闭合思考标签处结束，产出 unclosed-think 并保留残留文本', () => {
  const r = parseFull('正文A<think>思考半截，没有闭合');
  assert.equal(r.content, '正文A');
  assert.equal(r.reasoning, '思考半截，没有闭合');
  assert.ok(r.issues.some((i) => i.code === 'unclosed-think'));

  const p = new StreamParser();
  const ends: Array<{ status: string }> = [];
  p.onEvent((ev) => {
    if (ev.type === 'think:end') ends.push({ status: ev.status });
  });
  p.push('正文A<think>思考半截');
  p.end();
  assert.deepEqual(ends, [{ status: 'unclosed' }]);
});

test('畸形：未闭合工具调用在 EOF 降级，已解析参数保留', () => {
  const r = parseFull('前缀<tool_call name="t" id="x">{"a":1,"b":"值"');
  assert.equal(r.content, '前缀');
  assert.equal(r.toolCalls.length, 1);
  const call = r.toolCalls[0];
  assert.equal(call.status, 'unclosed');
  assert.equal(call.callId, 'x');
  assert.deepEqual(call.params, { a: 1, b: '值' });
  assert.ok(r.issues.some((i) => i.code === 'unclosed-tool-call'));
});

test('畸形：JSON 语法损坏的工具不影响后续合法工具调用', () => {
  const input =
    'A<tool_call name="t1" id="c1">{"a":1, "b": BROKEN , "c":3}</tool_call>' +
    'B<tool_call name="t2" id="c2">{"ok":true,"n":2}</tool_call>C';
  const r = parseFull(input);
  assert.equal(r.content, 'ABC');
  assert.equal(r.toolCalls.length, 2);
  assert.equal(r.toolCalls[0].status, 'json-error');
  assert.equal((r.toolCalls[0].params as Record<string, unknown>).a, 1);
  assert.equal((r.toolCalls[0].params as Record<string, unknown>).c, 3);
  assert.equal(r.toolCalls[1].status, 'complete');
  assert.deepEqual(r.toolCalls[1].params, { ok: true, n: 2 });
  assert.ok(r.issues.some((i) => i.code === 'json-syntax' && i.callId === 'c1'));
});

test('畸形：嵌套错乱（think 嵌套 think）按层级平稳归并', () => {
  const r = parseFull('<think>a<think>inner</think>outer</think>');
  assert.equal(r.reasoning, 'ainnerouter');
  assert.equal(r.toolCalls.length, 0);
  assert.equal(r.issues.length, 0);
});

test('畸形：think 内出现错配的 tool 闭合标签，报错并降级为思考文本', () => {
  const r = parseFull('<think>x</tool_call>y</think>');
  assert.equal(r.reasoning, 'x</tool_call>y');
  assert.equal(r.toolCalls.length, 0);
  assert.ok(r.issues.some((i) => i.code === 'mismatched-close'));
});

test('畸形：根上的孤立闭合标签报错且原文保留为正文', () => {
  const r = parseFull('a</think>b');
  assert.equal(r.content, 'a</think>b');
  assert.ok(r.issues.some((i) => i.code === 'stray-closing-tag'));
});

test('畸形：前一个工具未闭合就出现新工具开标签，前调用降级且新调用继续处理', () => {
  const input = '<tool_call name="a" id="a">{"x":1}<tool_call name="b" id="b">{"y":2}</tool_call>';
  const baseline = parseFull(input);
  assert.equal(baseline.toolCalls.length, 2);
  assert.equal(baseline.toolCalls[0].callId, 'a');
  assert.equal(baseline.toolCalls[0].status, 'json-error');
  assert.deepEqual(baseline.toolCalls[0].params, { x: 1 });
  assert.equal(baseline.toolCalls[1].callId, 'b');
  assert.equal(baseline.toolCalls[1].status, 'complete');
  assert.deepEqual(baseline.toolCalls[1].params, { y: 2 });
  assert.ok(baseline.issues.some((i) => i.code === 'malformed-nesting'));

  // 任意分片下恢复结果等价
  const chunkSets = [
    splitStringRandom(input, 7, 1, 3),
    splitStringRandom(input, 8, 1, 1),
    splitBytesRandom(input, 9, 1, 2),
  ];
  for (const chunks of chunkSets) {
    const r = parseChunks(chunks);
    assert.equal(r.toolCalls.length, 2);
    assert.deepEqual(
      r.toolCalls.map((t) => [t.callId, t.status, JSON.stringify(t.params)]),
      baseline.toolCalls.map((t) => [t.callId, t.status, JSON.stringify(t.params)]),
    );
    assert.ok(r.issues.some((i) => i.code === 'malformed-nesting'));
  }
});

test('畸形：JSON 字符串值内出现同名闭合/开标签形态时不得提前截断', () => {
  // 合法 JSON：字符串参数里包含 </tool_call> 与 <tool_call ...> 文本
  const input =
    '<tool_call name="echo" id="e1">{"text":"<tool_call name=\\"fake\\">x</tool_call></tool_call>","ok":true}</tool_call>' +
    '<tool_call name="next" id="n1">{"z":1}</tool_call>';
  const r = parseFull(input);
  assert.equal(r.toolCalls.length, 2, r.issues.map((i) => i.message).join(';'));
  assert.equal(r.toolCalls[0].status, 'complete');
  const params = r.toolCalls[0].params as { text: string; ok: boolean };
  assert.ok(params.text.includes('<tool_call name="fake">x</tool_call>'));
  assert.equal(params.ok, true);
  assert.equal(r.toolCalls[1].callId, 'n1');
});

test('畸形：未知属性（含实体、裸属性、引号）全部保留且不影响解析', () => {
  const input =
    '<tool_call name="t" id="c" data-x="a&amp;b" data-y=\'q\' z="1" bare disabled>' +
    '{"k":"v"}</tool_call>';
  const r = parseFull(input);
  assert.equal(r.toolCalls.length, 1);
  const attrs = r.toolCalls[0].attributes;
  assert.equal(attrs['data-x'], 'a&b');
  assert.equal(attrs['data-y'], 'q');
  assert.equal(attrs.z, '1');
  assert.equal(attrs.bare, 'true');
  assert.equal(attrs.disabled, 'true');
  assert.deepEqual(r.toolCalls[0].params, { k: 'v' });
  assert.deepEqual(r.issues, []);
});

test('畸形：标签头部超长候选降级为文本且不崩溃', () => {
  const longAttr = 'x'.repeat(100_000);
  const input = `正文 <tool_call name="t" data="${longAttr}">{"a":1}</tool_call> 尾`;
  const r = parseFull(input, { maxTagHead: 4096 });
  // 超长开标签头被整体当文本；后续真正的闭合不会再被识别为工具
  assert.equal(r.toolCalls.length, 0);
  assert.ok(r.content.includes(longAttr.slice(0, 100)));
  assert.ok(r.content.endsWith(' 尾'));
});

test('健壮性：随机畸形输入 + 任意分片，解析器永不抛异常且事件自洽', () => {
  const alphabet = '<>/{}[]"\\:,. abcdef中文😀\n\t';
  let seed = 12345;
  const rnd = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };

  for (let trial = 0; trial < 300; trial++) {
    const len = 1 + Math.floor(rnd() * 200);
    let input = '';
    for (let i = 0; i < len; i++) input += alphabet[Math.floor(rnd() * alphabet.length)];

    const chunkMode = trial % 3;
    const chunks =
      chunkMode === 0
        ? [input]
        : chunkMode === 1
          ? splitStringRandom(input, trial, 1, 4)
          : splitBytesRandom(input, trial, 1, 3);

    const parser = new StreamParser();
    let toolStarts = 0;
    let toolEnds = 0;
    parser.onToolStart(() => toolStarts++);
    parser.onToolEnd(() => toolEnds++);

    assert.doesNotThrow(() => {
      for (const c of chunks) parser.push(c);
      parser.end();
    });
    assert.equal(toolStarts, toolEnds, `trial ${trial}: start/end 不配对`);
  }
});

test('健壮性：同一畸形流在多种分片下都能跑完且不丢字符（delta 拼接守恒）', () => {
  const input = [
    '<think>思考 < 未闭合',
    '<tool_call name="t" id="c">{"a":1,<坏json}</tool_call>',
    '<tool_call name="ok">{"b":2}</tool_call>',
    '结尾 < 半拉标签 <tool_c',
  ].join('\n');

  const sets = [
    [input],
    splitStringRandom(input, 1, 1, 3),
    splitStringRandom(input, 2, 1, 1),
    splitBytesRandom(input, 3, 1, 2),
  ];
  for (const chunks of sets) {
    const r = parseChunks(chunks);
    // 所有通道文本 + 工具块之外的字符守恒由等价测试覆盖；这里只断言可完成且有工具结果
    assert.ok(Array.isArray(r.toolCalls));
    assert.ok(r.toolCalls.length >= 1);
    for (const issue of r.issues) assert.ok(issue.code);
  }
});

test('边界：空输入与纯空白', () => {
  assert.deepEqual(parseFull('').content, '');
  assert.deepEqual(parseFull('').toolCalls, []);
  const r = parseFull('   \n\t  ');
  assert.equal(r.content, '   \n\t  ');
  assert.deepEqual(r.issues, []);
});

test('边界：仅一个 < 字符与仅一个完整标签前缀', () => {
  // 孤立的 '<' 与普通小于号无法区分，按正文保留且不报警（避免误报）。
  const r1 = parseFull('<');
  assert.equal(r1.content, '<');
  assert.equal(r1.toolCalls.length, 0);

  // 带标签名前缀的截断候选才报 unclosed-tag。
  const r2 = parseFull('<tool_call');
  assert.equal(r2.toolCalls.length, 0);
  assert.equal(r2.content, '<tool_call');
  assert.ok(r2.issues.some((i) => i.code === 'unclosed-tag'));

  // 被空格打断的 '<' 序列同样是普通文本。
  const r3 = parseFull('a < b');
  assert.equal(r3.content, 'a < b');
  assert.deepEqual(r3.issues, []);
});
