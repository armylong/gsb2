/**
 * 跨测试共享的复杂夹具：同一段输出里同时包含
 * 正文、普通小于号/比较符、未识别伪标签、Markdown 代码块（含以假乱真的工具标签）、
 * 思考块（内含代码块与中文/emoji/转义）、两个真实工具调用（未知属性、嵌套 JSON、
 * 字符串内的尖括号与转义、多字节字符）。
 */

export const FENCE = '```';

export const RICH_STREAM = [
  '你好，这是一段包含多种情况的输出。',
  '普通比较：1 < 2 且 3 > 2，还有 a << b 和 x<y>z。',
  '伪标签：<div class="box">正文里的标签</div>、<span>x</span>、<toolcall>少下划线</toolcall>、<tool>短名</tool>。',
  '',
  `${FENCE}md`,
  '示例代码（不应被识别为工具调用）：',
  '<tool_call name="example" id="ex-1">{"code": "<tool_call>fake</tool_call>", "n": 1}</tool_call>',
  '</script>',
  FENCE,
  '',
  '<think>',
  '思考第一行：要调用工具。',
  '切分考验：中文“分析”与 emoji 😀 以及转义 \\u4e2d 在一起。',
  '思考里的代码块：',
  FENCE,
  '<tool_call name="fake_in_think_code">{"x":1}</tool_call>',
  FENCE,
  '思考结束前还有半角 < 和 >，以及 </thinkx> 伪闭合。',
  '</think>',
  '',
  '正文继续。',
  '',
  '<tool_call name="search" id="call-1" data-region="cn" retry="3">',
  '{"query":"北京 天气 <info>","limit":5,"filters":{"city":"北京","tags":["a<b","c>d"]},"meta":{"unicode":"\\u4e2d\\u6587","emoji":"😀"},"score":0.95,"ok":true,"nothing":null}',
  '</tool_call>',
  '',
  '中间正文，第二个调用：',
  '',
  '<tool_call name="calc" id="call-2" priority="high">{"expr":"1+1","nums":[1,2,3],"note":"引号\\"转义\\\\换行\\n结束"}</tool_call>',
  '',
  '全部完成。',
  '',
].join('\n');

export const RICH_EXPECTED_TOOLS = [
  {
    index: 0,
    callId: 'call-1',
    name: 'search',
    tagName: 'tool_call',
    attributes: { name: 'search', id: 'call-1', 'data-region': 'cn', retry: '3' },
    params: {
      query: '北京 天气 <info>',
      limit: 5,
      filters: { city: '北京', tags: ['a<b', 'c>d'] },
      meta: { unicode: '中文', emoji: '😀' },
      score: 0.95,
      ok: true,
      nothing: null,
    },
    status: 'complete',
  },
  {
    index: 1,
    callId: 'call-2',
    name: 'calc',
    tagName: 'tool_call',
    attributes: { name: 'calc', id: 'call-2', priority: 'high' },
    params: {
      expr: '1+1',
      nums: [1, 2, 3],
      note: '引号"转义\\换行\n结束',
    },
    status: 'complete',
  },
] as const;

/** 期望出现在正文里的关键片段（逐字）。 */
export const RICH_CONTENT_MUST_CONTAIN = [
  '你好，这是一段包含多种情况的输出。',
  '1 < 2 且 3 > 2',
  'a << b 和 x<y>z',
  '<div class="box">正文里的标签</div>',
  '<span>x</span>',
  '<toolcall>少下划线</toolcall>',
  '<tool>短名</tool>',
  `${FENCE}md`,
  '<tool_call name="example" id="ex-1">{"code": "<tool_call>fake</tool_call>", "n": 1}</tool_call>',
  '</script>',
  '全部完成。',
  '中间正文，第二个调用：',
];

/** 期望出现在思考片段里的关键片段（逐字）。 */
export const RICH_REASONING_MUST_CONTAIN = [
  '思考第一行：要调用工具。',
  '中文“分析”与 emoji 😀',
  '\\u4e2d',
  '<tool_call name="fake_in_think_code">{"x":1}</tool_call>',
  '半角 < 和 >',
  '</thinkx> 伪闭合',
];
