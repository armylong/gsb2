/**
 * 农贸批发电子价签安全演示 —— 全局共享类型定义
 * 主页面（index.html）与子窗体（child.html）共用同一套协议与数据模型。
 */

/** 运行模式：secure = 彻底加固模式（默认）；vuln = 漏洞对照模式（真实保留脆弱实现） */
export type Mode = 'secure' | 'vuln';

/** 摊位角色权限状态（攻击链试图篡改的核心状态） */
export type Role = 'viewer' | 'clerk' | 'admin';

export type ThemeName = 'fresh' | 'warm' | 'dark';

/** 摊位基础档案（本地演示数据） */
export interface Stall {
  id: string;
  /** 摊位名称，如「绿源蔬菜摊」 */
  name: string;
  /** 品类，如「蔬菜」 */
  category: string;
  /** 主打商品 */
  product: string;
  /** 价格（数值，单位见 unit） */
  price: number;
  /** 计价单位，如「元/斤」 */
  unit: string;
  /** 产地 / 供货地 */
  origin: string;
  /** 合法备注：刻意包含 < > & " ' 等特殊符号，加固后必须无损展示 */
  note: string;
  /** 价签标语（可由分享链接参数携带） */
  slogan: string;
}

/** 价签工作视图（子窗体可同步修改的字段，采用白名单字段） */
export interface TagView {
  stallId: string;
  product: string;
  price: number;
  unit: string;
  origin: string;
  note: string;
  slogan: string;
  updatedAt: number;
}

/** 允许子窗体修改的字段补丁（安全模式下的字段白名单） */
export type TagPatch = Partial<Pick<TagView, 'product' | 'price' | 'unit' | 'origin' | 'note' | 'slogan'>>;

/** 安全拦截 / 攻击观测日志类别 */
export type LogCategory =
  | 'param-key' // 异常 / 保留参数键名
  | 'prototype' // 原型链键名变体
  | 'nested-path' // 嵌套路径注入
  | 'fragment' // URL 片段（hash）注入
  | 'protocol' // 危险协议跳转
  | 'xss' // 模板渲染危险内容
  | 'dom-clobber' // 同名 DOM 元素劫持全局配置
  | 'origin' // 非法来源跨窗体消息
  | 'message' // 非法消息结构 / 协议
  | 'permission' // 越权 / 权限状态篡改
  | 'chain' // 组合链路步骤
  | 'info'; // 正常业务通信

export type LogAction = 'blocked' | 'escaped' | 'rejected' | 'flagged' | 'exploited' | 'info';

/** 一条安全记录 */
export interface LogEntry {
  id: number;
  /** HH:MM:SS.mmm */
  at: string;
  mode: Mode;
  category: LogCategory;
  /** 被拦截对象的关键标识：异常键名 / 非法 origin / 危险内容摘要 */
  target: string;
  /** 人类可读的处置说明 */
  detail: string;
  action: LogAction;
  /** 对应对抗语料编号（攻击演练台 / E2E 断言用） */
  vectorId?: string;
}

/** 地址栏参数经安全解析后得到的、类型化的合法覆盖项 */
export interface AddressOverrides {
  q?: string;
  stall?: string;
  slogan?: string;
  note?: string;
  theme?: ThemeName;
  next?: string;
}

/** 跨窗体消息协议常量（安全模式严格校验） */
export const PROTOCOL_NAME = 'freshmart-esl/v1';

export type WireMessageType = 'CHILD_HELLO' | 'TAG_REQUEST' | 'TAG_SYNC' | 'TAG_UPDATE' | 'SEC_LOG';

export interface WireMessage {
  protocol: typeof PROTOCOL_NAME;
  type: WireMessageType;
  from: 'main' | 'child';
  ts: number;
  stallId?: string;
  tag?: TagView;
  patch?: TagPatch;
  embed?: boolean;
  entry?: unknown;
}

/** 消息处理上下文：由主页面提供状态读写与渲染能力 */
export interface MessageContext {
  /** 当前选中摊位 id */
  selectedId: string;
  /** 读取某个摊位的价签 */
  getTag: (stallId: string) => TagView | undefined;
  /** 应用一个白名单补丁（安全策略已校验） */
  applyPatch: (stallId: string, patch: TagPatch) => TagView | undefined;
  /** 漏洞模式专用：不做字段白名单的全量写入（仅 vuln 策略会调用） */
  applyUnsafePatch?: (stallId: string, patch: Record<string, unknown>) => void;
  /** 安全模式下角色不可由消息修改；漏洞模式的脆弱处理器会调用它 */
  setRole?: (role: Role, reason: string) => void;
  /** 全量重渲染 */
  render: () => void;
  /** 把同步结果广播给所有子窗体 */
  broadcast?: (msg: WireMessage) => void;
}

export interface MessageOutcome {
  ok: boolean;
  reason?: string;
  category?: LogCategory;
}
