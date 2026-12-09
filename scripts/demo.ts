/**
 * 演示：把一段模型输出按 1~3 字符的随机粒度喂给 StreamParser，
 * 实时打印正文 / 思考 / 工具事件（刻意使用极端分片验证分片无关性）。
 * 运行：node scripts/demo.ts
 */

import { StreamParser, splitStringRandom } from '../src/index.ts';

const F = '```';
const sample = [
  '收到，我先分析一下。',
  '<think>',
  '用户想查询北京天气。',
  '注意：下面代码块里出现的工具标签只是示例，不应被当作真实调用：',
  F + 'ts',
  '<tool_call name="demo_example" id="demo-1">{"fake":true}</tool_call>',
  F,
  '示例结束，接下来调用真实工具。',
  '</think>',
  '我来帮你查询北京的天气。',
  '<tool_call name="get_weather" id="call-1" source="demo">',
  '{"city":"北京","unit":"celsius","days":[{"day":"今天","temp":26}]}',
  '</tool_call>',
  '查询结果：今天晴，26°C。',
  '',
].join('\n');

const parser = new StreamParser();
let currentChannel: 'text' | 'reasoning' | null = null;

const channelHeader = (channel: 'text' | 'reasoning'): void => {
  if (currentChannel === channel) return;
  currentChannel = channel;
  process.stdout.write(
    channel === 'text' ? '\n\x1b[32m【正文】\x1b[0m ' : '\n\x1b[36m【思考】\x1b[0m ',
  );
};

parser.on('text', (text: string) => {
  channelHeader('text');
  process.stdout.write(text);
});
parser.on('reasoning', (text: string) => {
  channelHeader('reasoning');
  process.stdout.write(text);
});
parser.on('tool-start', (call: { index: number; name: string; callId: string; attributes: Record<string, string> }) => {
  currentChannel = null;
  console.log(
    `\n\x1b[33m[工具开始]\x1b[0m #${call.index} ${call.name} (${call.callId}) 属性=${JSON.stringify(call.attributes)}`,
  );
});
parser.on('tool-args-delta', (id: string, path: (string | number)[], delta: string) => {
  process.stdout.write(`\x1b[33m  ↳ ${id}.${path.join('.')} 增量 ${JSON.stringify(delta)}\x1b[0m\n`);
});
parser.on('tool-args-update', (id: string, path: (string | number)[], value: unknown) => {
  console.log(`\x1b[33m  ↳ ${id}.${path.join('.')} 完整值 = ${JSON.stringify(value)}\x1b[0m`);
});
parser.on('tool-end', (call: { name: string; status: string; params: unknown }) => {
  currentChannel = null;
  console.log(`\n\x1b[35m[工具结束]\x1b[0m ${call.name} status=${call.status} params=${JSON.stringify(call.params)}`);
});
parser.on('issue', (issue: { severity: string; code: string; message: string }) => {
  console.log(`\n\x1b[31m[issue ${issue.severity}] ${issue.code}\x1b[0m ${issue.message}`);
});

const chunks = splitStringRandom(sample, 42, 1, 3);
console.log(`（${sample.length} 字符被切成 ${chunks.length} 个 1~3 字符的随机小块）`);
for (const chunk of chunks) parser.push(chunk);
const final = parser.end();
console.log(`\n\n—— 汇总：${final.toolCallCount} 个工具调用，${final.issueCount} 个 issue，共 ${final.totalChars} 字符 ——`);
