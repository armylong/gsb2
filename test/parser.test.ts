import { test } from 'node:test';
import assert from 'node:assert/strict';
import { StreamParser, parseFull } from '../src/index.ts';
import { parseChunks, recordEvents, concatDeltas, charChunks } from './helpers.ts';
import {
  RICH_STREAM,
  RICH_EXPECTED_TOOLS,
  RICH_CONTENT_MUST_CONTAIN,
  RICH_REASONING_MUST_CONTAIN,
  FENCE,
} from './fixture.ts';

test('基础分离：正文 / 思考 / 两个工具调用各归其位', () => {
  const r = parseFull(RICH_STREAM);

  for (const snippet of RICH_CONTENT_MUST_CONTAIN) {
    assert.ok(r.content.includes(snippet), `正文缺少片段: ${snippet.slice(0, 60)}`);
  }
  for (const snippet of RICH_REASONING_MUST_CONTAIN) {
    assert.ok(r.reasoning.includes(snippet), `思考缺少片段: ${snippet.slice(0, 60)}`);
  }

  assert.equal(r.toolCalls.length, 2);
  for (let i = 0; i < 2; i++) {
    const got = r.toolCalls[i];
    const want = RICH_EXPECTED_TOOLS[i];
    assert.equal(got.callId, want.callId);
    assert.equal(got.name, want.name);
    assert.equal(got.tagName, want.tagName);
    assert.equal(got.status, want.status);
    assert.deepEqual(got.attributes, want.attributes);
    assert.deepEqual(got.params, want.params);
  }
  // 富夹具应当零 issue
  assert.deepEqual(r.issues, [], `意外 issues: ${JSON.stringify(r.issues)}`);
});

test('误报防护：普通小于号、比较符、未识别伪标签全部留在正文', () => {
  const input = [
    'if (a < b && c > d) return;',
    'count < 10 且 x>y',
    '<3 是爱心，<< 不是标签，a<b>c',
    '<div class="x">a</div>',
    '<custom-tool name="x">{}</custom-tool>',
    '<tool_callx>name 差一个下划线</tool_callx>',
    '</unknown>',
  ].join('\n');
  const r = parseFull(input);
  assert.equal(r.toolCalls.length, 0);
  assert.equal(r.reasoning, '');
  assert.equal(r.content, input); // 没有任何真实结构块，正文逐字不变
  assert.deepEqual(r.issues, []);
});

test('误报防护：Markdown 围栏代码块中的真实形态工具标签不被识别', () => {
  const input = [
    '正文前。',
    FENCE + 'ts',
    '<tool_call name="real_looking" id="x">{"a":1}</tool_call>',
    'const s = "</tool_call>";',
    FENCE,
    '正文后。',
  ].join('\n');
  const r = parseFull(input);
  assert.equal(r.toolCalls.length, 0);
  assert.ok(r.content.includes('<tool_call name="real_looking" id="x">{"a":1}</tool_call>'));
  assert.ok(r.content.includes('const s = "</tool_call>";'));
  assert.ok(r.content.startsWith('正文前。\n'));
  assert.ok(r.content.endsWith('\n正文后。'));
});

test('围栏被分片切断时仍能正确进入代码块屏蔽', () => {
  const input = '前文\n``\n`<tool_call name="x">{"a":1}</tool_call>\n```\n后文';
  // 刻意把三个反引号切到不同块
  const chunks = ['前文\n``', '`\n<tool_call name="x">{"a":1}</tool_call>\n```', '\n后文'];
  const r = parseChunks(chunks);
  assert.equal(r.toolCalls.length, 0);
  assert.ok(r.content.includes('<tool_call name="x">'));
  assert.ok(r.content.includes('后文'));
});

test('自定义标签名：toolTags / thinkTags 可配置', () => {
  const input = '<thought>思考</thought><function_call name="f">{"k":1}</function_call>';
  const r = parseFull(input, { thinkTags: ['thought'], toolTags: ['function_call'] });
  assert.equal(r.reasoning, '思考');
  assert.equal(r.toolCalls.length, 1);
  assert.equal(r.toolCalls[0].name, 'f');
  assert.deepEqual(r.toolCalls[0].params, { k: 1 });

  // 默认配置下这些标签不被识别
  const r2 = parseFull(input);
  assert.equal(r2.reasoning, '');
  assert.equal(r2.toolCalls.length, 0);
  assert.ok(r2.content.includes('<thought>'));
});

test('大小写不敏感匹配（默认）与 caseSensitive', () => {
  const input = '<THINK>中文思考</THINK><TOOL_CALL NAME="t" ID="z">{"a":1}</TOOL_CALL>';
  const r = parseFull(input);
  assert.equal(r.reasoning, '中文思考');
  assert.equal(r.toolCalls.length, 1);
  assert.equal(r.toolCalls[0].callId, 'z');
  assert.equal(r.toolCalls[0].attributes['NAME'], 't');

  const r2 = parseFull(input, { caseSensitive: true });
  assert.equal(r2.reasoning, '');
  assert.equal(r2.toolCalls.length, 0);
});

test('工具名/调用 id 的多种属性回退', () => {
  const cases: Array<[string, string, string]> = [
    ['<tool_call function="fn_a">{"x":1}</tool_call>', 'fn_a', 'call-0'],
    ['<tool_call tool="fn_b" call_id="cid-2">{"x":1}</tool_call>', 'fn_b', 'cid-2'],
    ['<tool_call tool_name="fn_c" callId="cid3">{"x":1}</tool_call>', 'fn_c', 'cid3'],
    ['<tool_call>{"x":1}</tool_call>', 'tool_call', 'call-0'],
  ];
  for (const [input, name, id] of cases) {
    const r = parseFull(input);
    assert.equal(r.toolCalls.length, 1, input);
    assert.equal(r.toolCalls[0].name, name, input);
    assert.equal(r.toolCalls[0].callId, id, input);
  }
});

test('自闭合工具标签与自闭合思考标签', () => {
  const r = parseFull('<think/><tool_call name="empty" id="e1" x="1"/>');
  assert.equal(r.reasoning, '');
  assert.equal(r.toolCalls.length, 1);
  assert.equal(r.toolCalls[0].callId, 'e1');
  assert.deepEqual(r.toolCalls[0].params, {});
  assert.equal(r.toolCalls[0].attributes.x, '1');
  assert.ok(r.issues.some((i) => i.code === 'empty-json'));
});

test('流式事件顺序与 delta 拼接：1 字符分片', () => {
  const chunks = charChunks(RICH_STREAM, 1);
  const { events, result } = recordEvents(chunks);

  // delta 拼接必须等于归并文本（任何分片都不丢字符）
  assert.equal(concatDeltas(events, 'text:delta'), result.content);
  assert.equal(concatDeltas(events, 'reasoning:delta'), result.reasoning);

  // 事件生命周期顺序
  const thinkStart = events.findIndex((e) => e.type === 'think:start');
  const thinkEnd = events.findIndex((e) => e.type === 'think:end');
  assert.ok(thinkStart >= 0 && thinkEnd > thinkStart);
  const firstToolStart = events.findIndex((e) => e.type === 'tool:start');
  const firstToolEnd = events.findIndex((e) => e.type === 'tool:end');
  assert.ok(firstToolStart >= 0 && firstToolEnd > firstToolStart);

  // 参数 delta/update 发生在 start 与 end 之间
  const deltaIdx = events.findIndex((e) => e.type === 'tool:args-delta');
  const updateIdx = events.findIndex((e) => e.type === 'tool:args-update');
  assert.ok(deltaIdx > firstToolStart && deltaIdx < firstToolEnd);
  assert.ok(updateIdx > firstToolStart && updateIdx < firstToolEnd);

  // 字符串参数的 delta 能拼出原值
  const cityDeltas = events
    .filter((e) => e.type === 'tool:args-delta' && e.callId === 'call-1' && e.path[0] === 'query')
    .map((e) => (e.type === 'tool:args-delta' ? e.delta : ''))
    .join('');
  assert.equal(cityDeltas, '北京 天气 <info>');
});

test('Node 风格事件 API 可用', () => {
  const p = new StreamParser();
  const texts: string[] = [];
  const ended: Array<{ callId: string; params: unknown }> = [];
  p.onText((t) => texts.push(t));
  p.onToolEnd((c) => ended.push({ callId: c.callId, params: c.params }));
  p.push('正文<tool_call name="t" id="c1">{"a":');
  p.push('1}</tool_call>尾');
  const final = p.end();
  assert.equal(texts.join(''), '正文尾');
  assert.deepEqual(ended.map((c) => c.callId), ['c1']);
  assert.equal((ended[0].params as { a: number }).a, 1);
  assert.equal(final.toolCallCount, 1);
});

test('push after end 被安全忽略，end 幂等', () => {
  const p = new StreamParser();
  p.push('abc');
  const f1 = p.end();
  assert.doesNotThrow(() => p.push('<tool_call>'));
  const f2 = p.end();
  assert.equal(f1.totalChars, f2.totalChars);
  assert.equal(f2.toolCallCount, 0);
});
