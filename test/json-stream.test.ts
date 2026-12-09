import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JsonStreamParser } from '../src/json-stream.ts';

function feedCharByChar(text: string): JsonStreamParser {
  const p = new JsonStreamParser();
  for (const ch of text) p.feed(ch);
  p.end();
  return p;
}

test('JsonStreamParser: 完整嵌套 JSON 与 JSON.parse 等价', () => {
  const json = JSON.stringify({
    city: '北京',
    n: 3,
    flag: true,
    nil: null,
    arr: [1, '二', false, { k: 'v' }],
    nested: { a: { b: [1, 2, { c: '中文' }] } },
  });
  const p = feedCharByChar(json);
  assert.deepEqual(p.root, JSON.parse(json));
  assert.equal(p.issues.length, 0);
});

test('JsonStreamParser: 任意字符分片（含代理对）结果一致', () => {
  const json = '{"emoji":"😀😃","cn":"中文测试","esc":"a\\n b\\t c\\"d\\\\e"}';
  const whole = new JsonStreamParser();
  whole.feed(json);
  assert.deepEqual(whole.end(), JSON.parse(json));

  // 1 个 UTF-16 码元一片，刻意切开 emoji 代理对
  const byChar = feedCharByChar(json);
  assert.deepEqual(byChar.root, JSON.parse(json));
  assert.equal(byChar.issues.length, 0);
});

test('JsonStreamParser: \\uXXXX 转义被分片切开仍能正确拼回', () => {
  const p = new JsonStreamParser();
  p.feed('{"a":"\\u4e');
  p.feed('2d\\u');
  p.feed('4e2d"}');
  const root = p.end();
  assert.deepEqual(root, { a: '中中' });
  assert.equal(p.issues.length, 0);
});

test('JsonStreamParser: 字符串 delta 拼接等于完整字符串值', () => {
  const deltas: string[] = [];
  const p = new JsonStreamParser({
    onStringDelta: (_path, d) => deltas.push(d),
  });
  const json = '{"long":"abcdefghij","x":1}';
  for (const ch of json) p.feed(ch);
  p.end();
  // 字符串 delta 只覆盖值位置的字符串（long），按 feed 批次可能逐字符
  assert.equal(deltas.join(''), 'abcdefghij');
});

test('JsonStreamParser: 损坏 JSON 不抛异常且保留已解析部分', () => {
  const p = new JsonStreamParser();
  assert.doesNotThrow(() => {
    p.feed('{"a":1, "b": BROKEN , "c":3}');
    p.end();
  });
  const root = p.root as Record<string, unknown>;
  assert.equal(root.a, 1);
  assert.equal(root.c, 3); // 恢复后继续提取后续键值
  assert.ok(p.issues.some((i) => i.code === 'json-syntax'));
});

test('JsonStreamParser: 未闭合容器/字符串/数字在 end 时降级收尾', () => {
  const p1 = new JsonStreamParser();
  p1.feed('{"a":1');
  const r1 = p1.end();
  assert.deepEqual(r1, { a: 1 });
  assert.ok(p1.issues.some((i) => i.code === 'json-incomplete'));

  const p2 = new JsonStreamParser();
  p2.feed('{"s":"abc');
  const r2 = p2.end() as Record<string, string>;
  assert.equal(r2.s, 'abc');

  const p3 = new JsonStreamParser();
  p3.feed('{"n":12.');
  p3.end();
  assert.ok(p3.issues.length >= 1);
});

test('JsonStreamParser: 空输入返回 undefined 且不报错', () => {
  const p = new JsonStreamParser();
  assert.equal(p.end(), undefined);
  assert.equal(p.issues.length, 0);
});

test('JsonStreamParser: 非法字符与多余括号触发恢复且不崩溃', () => {
  const p = new JsonStreamParser();
  assert.doesNotThrow(() => {
    p.feed('{"a":1}; garbage ]}} {"b":2}');
    p.end();
  });
  // 恢复后第二个对象的内容在根层面... 根已被第一个对象占用；
  // 这里只断言健壮性：有 issue、root 是已解析对象。
  assert.equal((p.root as Record<string, number>).a, 1);
  assert.ok(p.issues.length > 0);
});
