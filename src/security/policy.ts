/**
 * 双模式安全策略接口：安全加固策略与漏洞对照策略实现同一接口，
 * 主页面 / 子窗体 / 攻击演练台 / E2E 均面向该接口编程，便于逐条对照。
 */
import type { SecurityLogStore } from '../shared/logger';
import type { AddressOverrides, MessageContext, MessageOutcome, Mode, TagView } from '../shared/types';

export interface AddressInput {
  search: string;
  hash: string;
}

/** 导航 sinks：生产环境用 window.location；演练台批量执行用记录器避免真的跳页 */
export interface NavSink {
  assign(url: string): void;
}

export interface Policy {
  readonly mode: Mode;
  /** 解析并应用地址栏（search+hash），返回类型化覆盖项；所有处置写入 log */
  applyAddress(input: AddressInput, log: SecurityLogStore, vectorId?: string): AddressOverrides;
  /** 生成价签卡片 innerHTML（安全实现全量转义；脆弱实现原样插值） */
  tagCardHtml(tag: TagView): string;
  /** 跳转：安全实现校验协议/同源；脆弱实现直接赋值 */
  navigate(target: string, log: SecurityLogStore, sink?: NavSink, vectorId?: string): boolean;
  /** postMessage 来源判定 */
  originAllowed(origin: string): boolean;
  /** 处理一条跨窗体消息（生产 listener 与演练台合成事件共用） */
  handleMessage(event: MessageEvent, ctx: MessageContext, log: SecurityLogStore): MessageOutcome;
  /** 对模板内容做危险扫描并记录（演练台 xss/dom 向量使用） */
  inspectContent(content: string, field: string, log: SecurityLogStore, vectorId?: string): void;
  /** 测试 / 演练用内部状态快照 */
  inspect(): Record<string, unknown>;
}

/** 从 MessageEvent 上读取演练台注入的语料编号 */
export function vectorIdOf(event: MessageEvent): string | undefined {
  return (event as unknown as { __vectorId?: string }).__vectorId;
}

/** 构造一个带语料编号的合成消息事件（演练台 / E2E 共用） */
export function forgedMessageEvent(origin: string, data: unknown, vectorId?: string): MessageEvent {
  const ev = new MessageEvent('message', { origin, data });
  if (vectorId) (ev as unknown as { __vectorId?: string }).__vectorId = vectorId;
  return ev;
}
