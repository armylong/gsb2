/**
 * 安全记录存储：主页面与子窗体各持一个实例，
 * 面板组件订阅后实时渲染「拦截记录」。
 */
import type { LogEntry, LogCategory, LogAction, Mode } from './types';

type Listener = () => void;

function timestamp(): string {
  const d = new Date();
  const p = (n: number, l = 2) => String(n).padStart(l, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}.${p(d.getMilliseconds(), 3)}`;
}

export class SecurityLogStore {
  entries: LogEntry[] = [];
  private listeners = new Set<Listener>();
  private seq = 1;

  constructor(public readonly mode: Mode) {}

  record(input: {
    category: LogCategory;
    target: string;
    detail: string;
    action: LogAction;
    vectorId?: string;
    at?: string;
  }): LogEntry {
    const entry: LogEntry = {
      id: this.seq++,
      at: input.at ?? timestamp(),
      mode: this.mode,
      category: input.category,
      target: input.target.length > 500 ? input.target.slice(0, 500) + '…' : input.target,
      detail: input.detail,
      action: input.action,
      vectorId: input.vectorId,
    };
    this.entries.unshift(entry);
    if (this.entries.length > 800) this.entries.length = 800;
    this.emit();
    return entry;
  }

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emit() {
    this.listeners.forEach((fn) => fn());
  }

  clear() {
    this.entries = [];
    this.emit();
  }

  /** 按类别统计 */
  stats(): Record<LogCategory, number> {
    const acc = {} as Record<LogCategory, number>;
    for (const e of this.entries) acc[e.category] = (acc[e.category] ?? 0) + 1;
    return acc;
  }

  /** 被拦截/处置（非 info、非 exploited）的记录数 */
  blockedCount(): number {
    return this.entries.filter((e) => e.action === 'blocked' || e.action === 'escaped' || e.action === 'rejected' || e.action === 'flagged').length;
  }
}

export const CATEGORY_META: Record<LogCategory, { label: string; icon: string; tone: string }> = {
  'param-key': { label: '异常参数键名', icon: '🔑', tone: 'cat-key' },
  prototype: { label: '原型链污染', icon: '🧬', tone: 'cat-proto' },
  'nested-path': { label: '嵌套路径注入', icon: '🪆', tone: 'cat-nested' },
  fragment: { label: '片段标识注入', icon: '🔖', tone: 'cat-frag' },
  protocol: { label: '危险协议跳转', icon: '🧭', tone: 'cat-proto-col' },
  xss: { label: '模板危险内容', icon: '💉', tone: 'cat-xss' },
  'dom-clobber': { label: '同名DOM劫持', icon: '🏷️', tone: 'cat-dom' },
  origin: { label: '非法来源消息', icon: '📡', tone: 'cat-origin' },
  message: { label: '非法消息结构', icon: '📦', tone: 'cat-msg' },
  permission: { label: '越权篡改', icon: '🚪', tone: 'cat-perm' },
  chain: { label: '组合链路', icon: '⛓️', tone: 'cat-chain' },
  info: { label: '正常通信', icon: '✅', tone: 'cat-info' },
};

export const ACTION_META: Record<LogAction, { label: string; cls: string }> = {
  blocked: { label: '已拦截', cls: 'act-blocked' },
  escaped: { label: '已转义无害化', cls: 'act-escaped' },
  rejected: { label: '已拒绝', cls: 'act-rejected' },
  flagged: { label: '已标记', cls: 'act-flagged' },
  exploited: { label: '漏洞触发(对照)', cls: 'act-exploited' },
  info: { label: '正常', cls: 'act-info' },
};
