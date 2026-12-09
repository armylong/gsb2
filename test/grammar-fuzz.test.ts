import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseFull } from '../src/index.ts';
import {
  mulberry32,
  splitStringByCodeUnits,
  splitStringByUtf8Bytes,
  splitStringRandom,
  splitBytesRandom,
} from '../src/index.ts';
import { parseChunks } from './helpers.ts';
import type { ParseResult } from '../src/index.ts';

/**
 * 语法级模糊等价测试：用确定性种子生成大量“多层内容 + 特殊字符 + 畸形围栏/标签/JSON”
 * 的随机流，对每条流比较整串解析与多种极端分片（含逐字符、逐字节）的归并结果。
 *
 * 该测试在开发中曾稳定复现三类切块相关缺陷：
 *  - 行首上下文在缓冲压缩后丢失，导致行中 ``` 被误判为围栏行首；
 *  - 闭合围栏游程刚凑齐就提前闭合，未等待本行的 info 串/换行；
 *  - 超长围栏游程（如 ``````ts 跨块拼成 6 个反引号）只按前 3 个记录长度。
 */

const ATOMS = [
  '正文', '你好世界', '中文标点，。！？；', 'emoji😀🎉', 'a < b', '3 > 2', 'x<<y', 'a<b>c',
  '<div class="x">标签</div>', '<span>', '</span>', '<toolcall>伪</toolcall>', '<tool>短</tool>',
  '普通文本 with english 123', '反斜杠\\和引号"', 'tab\there', '换行\n',
  '<', '>', '</', '< ', '<<', '```', '~~~', '`inline`', '$中', '\\u4e2d',
  '比较 5<=6 且 7>=8', 'URL https://example.com/a?b=1&c=2', '模板 ${x}',
];

function randJsonValue(rnd: () => number, depth: number): unknown {
  const k = Math.floor(rnd() * (depth > 2 ? 4 : 7));
  if (k === 0) return Math.floor(rnd() * 1000) / 10;
  if (k === 1) return rnd() > 0.5;
  if (k === 2) return null;
  if (k === 3) {
    const pool = [
      '北京', 'abc<def>', 'a"b\\c', '换行\n\t', 'emoji😀', '\\u4e2d',
      '</tool_call>', '<tool_call x="y">', '',
    ];
    return pool[Math.floor(rnd() * pool.length)] + (rnd() > 0.7 ? '尾巴' : '');
  }
  if (k === 4) return Array.from({ length: Math.floor(rnd() * 4) }, () => randJsonValue(rnd, depth + 1));
  return Object.fromEntries(
    Array.from({ length: Math.floor(rnd() * 4) }, (_, i) => [
      `k${i}_${Math.floor(rnd() * 99)}`,
      randJsonValue(rnd, depth + 1),
    ]),
  );
}

function randAttrs(rnd: () => number): string {
  const names = ['name', 'id', 'data-x', 'priority', 'source', 'class', 'NAME', 'ID'];
  let s = '';
  const n = 1 + Math.floor(rnd() * 3);
  for (let i = 0; i < n; i++) {
    const name = names[Math.floor(rnd() * names.length)];
    const val = ['get_x', 'call-9', 'cn', 'a&amp;b', 'v"q', ''][Math.floor(rnd() * 6)];
    const quote = rnd() > 0.5 ? '"' : "'";
    s += ` ${name}=${quote}${val}${quote}`;
    if (rnd() > 0.8) s += ' bare';
  }
  return s;
}

function genStream(seed: number): string {
  const rnd = mulberry32(seed);
  const parts: string[] = [];
  const blocks = 3 + Math.floor(rnd() * 8);
  for (let b = 0; b < blocks; b++) {
    const kind = Math.floor(rnd() * 6);
    if (kind === 0) {
      const n = 1 + Math.floor(rnd() * 6);
      for (let i = 0; i < n; i++) parts.push(ATOMS[Math.floor(rnd() * ATOMS.length)]);
      parts.push('\n');
    } else if (kind === 1) {
      parts.push('<think>');
      const n = 1 + Math.floor(rnd() * 5);
      for (let i = 0; i < n; i++) parts.push(ATOMS[Math.floor(rnd() * ATOMS.length)]);
      if (rnd() > 0.5) parts.push('```\n<tool_call name="fake">{"z":1}</tool_call>\n```');
      parts.push(rnd() > 0.15 ? '</think>' : '');
    } else if (kind === 2) {
      const tag = rnd() > 0.2 ? 'tool_call' : 'TOOL_CALL';
      parts.push(`<${tag}${randAttrs(rnd)}>`);
      parts.push(JSON.stringify(randJsonValue(rnd, 0)));
      parts.push(rnd() > 0.1 ? `</${tag}>` : '');
    } else if (kind === 3) {
      parts.push('```' + (rnd() > 0.5 ? 'ts' : ''));
      parts.push('\n');
      parts.push(ATOMS[Math.floor(rnd() * ATOMS.length)]);
      parts.push('\n<tool_call name="in_code">{"a":1}</tool_call>\n');
      parts.push('```\n');
    } else if (kind === 4) {
      parts.push(
        '<tool_call name="bad" id="bad">{"a":1,' +
          (rnd() > 0.5 ? ' BROKEN ' : '"k":') +
          ',"c":2}</tool_call>',
      );
    } else {
      parts.push(
        [
          '<div>', '</div>', '<tool_call', '</tool_call>', '<think>', '</think>',
          '</tool_call>', '<unknown x="1">',
        ][Math.floor(rnd() * 8)],
      );
    }
  }
  return parts.join('');
}

/** 归一化到可 JSON 比较的结构（保留偏移与问题位置，它们也必须分片无关）。 */
function normalize(r: ParseResult) {
  return {
    content: r.content,
    reasoning: r.reasoning,
    tools: r.toolCalls.map((t) => [
      t.index, t.callId, t.name, t.tagName, t.attributes, t.params, t.status,
      t.startOffset, t.endOffset,
    ]),
    issues: r.issues.map((i) => [i.code, i.severity, i.offset, i.callId ?? '', i.tag ?? '']),
  };
}

test('语法模糊：80 条随机多层流 × 4 种极端分片与整串结果完全等价', () => {
  for (let seed = 1; seed <= 80; seed++) {
    const text = genStream(seed * 7919 + 13);
    const baseline = normalize(parseFull(text));

    const strategies: Array<[string, Array<string | Uint8Array>]> = [
      ['char1', splitStringByCodeUnits(text, 1)],
      ['charRandom', splitStringRandom(text, seed, 1, 5)],
      ['byte1', splitStringByUtf8Bytes(text, 1)],
      ['byteRandom', splitBytesRandom(text, seed + 1000, 1, 4)],
    ];

    for (const [name, chunks] of strategies) {
      const actual = normalize(parseChunks(chunks));
      assert.deepEqual(actual, baseline, `seed=${seed} strategy=${name} len=${text.length}`);
    }
  }
});
