import type { Scope, StatusMessage } from '../announcer/types';

/** 演示剧情里的单条消息 */
export interface DemoMessage {
  operationId: string;
  operationLabel: string;
  kind: StatusMessage['kind'];
  text: string;
  scope: Scope;
  terminal?: boolean;
}

/** 演示的一步：到达一组消息（同步到达即可验证合并），或切换可操作界面 */
export interface DemoStep {
  title: string;
  expectation: string;
  scope?: Scope;
  messages?: DemoMessage[];
}

const opA = 'op-A';
const opB = 'op-B';
const opPanel = 'op-P';

/**
 * 内置剧情：保存(A) 与 读取(B) 两项操作交错到达，
 * 覆盖合并、急错误插队、进度去重、结束后旧进度丢弃、作用域暂缓全部规则。
 */
export const DEMO_SCRIPT: DemoStep[] = [
  {
    title: '① 保存 A：三条普通提示一口气到达',
    expectation: '同批 3 条 polite 合并成一次播报；记录区 3 行均标“已合并”',
    messages: [
      { operationId: opA, operationLabel: '保存 A', kind: 'info', text: '正在校验保存 A 的内容', scope: 'main' },
      { operationId: opA, operationLabel: '保存 A', kind: 'info', text: '正在写入保存 A', scope: 'main' },
      { operationId: opA, operationLabel: '保存 A', kind: 'info', text: '保存 A 已完成', scope: 'main', terminal: true },
    ],
  },
  {
    title: '② 读取 B 开始：20% 进度',
    expectation: 'polite 播报一次进度，未合并',
    messages: [
      { operationId: opB, operationLabel: '读取 B', kind: 'progress', text: '读取 B：20%', scope: 'main' },
    ],
  },
  {
    title: '③ 读取 B：40%，同时一条急错误插队',
    expectation: '错误走 alert 立即播报；进度走 polite，二者互不等待',
    messages: [
      { operationId: opB, operationLabel: '读取 B', kind: 'progress', text: '读取 B：40%', scope: 'main' },
      { operationId: opB, operationLabel: '读取 B', kind: 'error', text: '读取 B 出现连接中断，需要立即处理', scope: 'main' },
    ],
  },
  {
    title: '④ 读取 B：又一条 40%（重复）',
    expectation: '与上一条进度文本相同，标记“重复去重”，不写入状态区域',
    messages: [
      { operationId: opB, operationLabel: '读取 B', kind: 'progress', text: '读取 B：40%', scope: 'main' },
    ],
  },
  {
    title: '⑤ 读取 B：60% 与 80% 同批到达',
    expectation: '两条新进度合并为一次播报',
    messages: [
      { operationId: opB, operationLabel: '读取 B', kind: 'progress', text: '读取 B：60%', scope: 'main' },
      { operationId: opB, operationLabel: '读取 B', kind: 'progress', text: '读取 B：80%', scope: 'main' },
    ],
  },
  {
    title: '⑥ 读取 B 完成',
    expectation: '终结消息正常播报；该操作标记为已结束',
    messages: [
      { operationId: opB, operationLabel: '读取 B', kind: 'progress', text: '读取 B：100%，读取完成', scope: 'main', terminal: true },
    ],
  },
  {
    title: '⑦ 迟到的旧进度 80% 到达',
    expectation: '操作已结束，标记“过期丢弃”，不会盖过完成提示',
    messages: [
      { operationId: opB, operationLabel: '读取 B', kind: 'progress', text: '读取 B：80%', scope: 'main' },
    ],
  },
  {
    title: '⑧ 打开子面板',
    expectation: '可操作界面切到 panel；焦点进入面板，主页面消息开始暂缓',
    scope: 'panel',
  },
  {
    title: '⑨ 面板操作：两条提示合并',
    expectation: 'panel 作用域消息正常写入 polite 并合并',
    messages: [
      { operationId: opPanel, operationLabel: '面板操作 P', kind: 'info', text: '面板任务已开始', scope: 'panel' },
      { operationId: opPanel, operationLabel: '面板操作 P', kind: 'info', text: '面板任务已保存', scope: 'panel', terminal: true },
    ],
  },
  {
    title: '⑩ 主页面又来消息（面板仍开着）',
    expectation: 'main 作用域消息只记“暂缓”，不碰状态区域、不发声',
    messages: [
      { operationId: 'op-C', operationLabel: '后台保存 C', kind: 'info', text: '后台保存 C 已完成', scope: 'main', terminal: true },
    ],
  },
  {
    title: '⑪ 关闭子面板',
    expectation: '第⑩步暂缓的消息补播；本步新到达的主页面提示也正常播报，记录里能看到到达与处理时间差',
    scope: 'main',
    messages: [
      { operationId: 'op-C2', operationLabel: '后台保存 C', kind: 'info', text: '后台保存 C 的后续清理已完成', scope: 'main' },
    ],
  },
  {
    title: '⑫ 新一轮读取失败（同一句“读取完成”来自不同操作）',
    expectation: '新操作 D 独立计数；30% 与终态失败同批，进度被终态覆盖记“过期丢弃”，失败错误走 alert',
    messages: [
      { operationId: 'op-D', operationLabel: '读取 D', kind: 'progress', text: '读取 D：30%', scope: 'main' },
      { operationId: 'op-D', operationLabel: '读取 D', kind: 'error', text: '读取 D 校验失败，已停止', scope: 'main', terminal: true },
    ],
  },
  {
    title: '⑬ 读取 D 的迟到进度',
    expectation: '失败即终结，旧进度同样“过期丢弃”，不会盖过失败提示',
    messages: [
      { operationId: 'op-D', operationLabel: '读取 D', kind: 'progress', text: '读取 D：30%', scope: 'main' },
    ],
  },
  {
    title: '⑭ 另一项操作 E 也说“读取完成”',
    expectation: '与 B 的完成句文本相同，但 operationId 不同，仍正常播报',
    messages: [
      { operationId: 'op-E', operationLabel: '读取 E', kind: 'progress', text: '读取 E：100%，读取完成', scope: 'main', terminal: true },
    ],
  },
];

let manualSeq = 0;
export function makeMessage(partial: Omit<StatusMessage, 'operationId' | 'operationLabel'> & {
  operationId?: string;
  operationLabel?: string;
}): StatusMessage {
  manualSeq += 1;
  return {
    operationId: partial.operationId ?? `manual-${manualSeq}`,
    operationLabel: partial.operationLabel ?? '手动操作',
    kind: partial.kind,
    text: partial.text,
    scope: partial.scope,
    terminal: partial.terminal,
  };
}
