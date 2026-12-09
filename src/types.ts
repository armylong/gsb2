/**
 * 流式解析器的公共类型定义。
 *
 * 协议（可通过 ParserOptions 调整标签名）：
 *  - 思考片段：<think>...</think>（默认同时识别 <thinking>）
 *  - 工具调用：<tool_call name="..." id="..." [任意未知属性...]>JSON 参数</tool_call>
 *  - 其余所有字符（含普通小于号、Markdown 代码块、未识别伪标签）均属于正文。
 */

/** JSON 参数中的路径段（对象键或数组下标）。 */
export type PathSegment = string | number;
export type JsonPath = PathSegment[];

/** 解析过程中产生的问题码。所有畸形输入都只会产生 issue，不会抛出异常。 */
export type IssueCode =
  | 'unclosed-tag'
  | 'unclosed-think'
  | 'unclosed-tool-call'
  | 'mismatched-close'
  | 'stray-closing-tag'
  | 'malformed-tag'
  | 'malformed-nesting'
  | 'empty-json'
  | 'json-syntax'
  | 'json-incomplete'
  | 'internal';

export type Severity = 'error' | 'warning';

export interface ParseIssue {
  code: IssueCode | (string & {});
  severity: Severity;
  message: string;
  /** 相对于解码后字符流的起始偏移（尽力而为，分片方式无关）。 */
  offset?: number;
  /** 关联的工具调用 id（JSON 类问题）。 */
  callId?: string;
  /** 关联的标签名。 */
  tag?: string;
}

export type ToolStatus =
  | 'streaming'
  | 'complete'
  | 'json-error'
  | 'unclosed';

/** 一个工具调用的最终（或当前）结构化结果。 */
export interface ToolCallResult {
  /** 流中第几个工具调用，从 0 开始。 */
  index: number;
  /** 优先取 id/call_id/callId 属性，否则 `call-${index}`。 */
  callId: string;
  /** 工具名：name/function/tool/tool_name 属性，缺省回退为标签名。 */
  name: string;
  /** 标签原文名（保留大小写，受 caseSensitive 影响匹配）。 */
  tagName: string;
  /** 开标签上的全部属性，未知属性原样保留。 */
  attributes: Record<string, string>;
  /** 标签内部 JSON 解析出的参数（损坏时为已恢复的部分结果）。 */
  params: unknown;
  status: ToolStatus;
  /** 最主要的关联问题（如有）。 */
  issue?: ParseIssue;
  /** 开标签 `<` 在解码流中的偏移。 */
  startOffset: number;
  /** 闭标签 `>` 之后的偏移（未闭合时为流末尾）。 */
  endOffset?: number;
}

/** 解析器向外推送的事件联合类型。 */
export type ParserEvent =
  | { type: 'text:delta'; text: string; offset: number }
  | { type: 'reasoning:delta'; text: string; offset: number }
  | { type: 'think:start'; id: number; tagName: string; offset: number }
  | {
      type: 'think:end';
      id: number;
      tagName: string;
      status: 'complete' | 'unclosed';
      offset: number;
      issue?: ParseIssue;
    }
  | { type: 'tool:start'; call: ToolCallResult }
  | {
      type: 'tool:args-delta';
      callId: string;
      /** 当前正在增长的字符串参数路径。 */
      path: JsonPath;
      delta: string;
    }
  | {
      type: 'tool:args-update';
      callId: string;
      /** 已完整读取的标量 / 容器路径。 */
      path: JsonPath;
      value: unknown;
    }
  | { type: 'tool:end'; call: ToolCallResult }
  | { type: 'issue'; issue: ParseIssue }
  | { type: 'finish'; final: ParserFinal };

/**
 * StreamParser 结束时的轻量摘要。
 * 解析核心不累积任何正文 / 工具结果 / issue（保证超长流下内存有界）；
 * 需要完整结构化结果请使用 ResultAccumulator（或 parseFull），
 * 它通过事件归并并保留最终结果。
 */
export interface ParserFinal {
  /** 已喂入的解码后字符总数。 */
  totalChars: number;
  /** 完整收尾的工具调用数量（与 tool:end 事件数一致）。 */
  toolCallCount: number;
  /** 产生的 issue 数量（与 issue 事件数一致）。 */
  issueCount: number;
}

/** ResultAccumulator 归并后的完整结构化结果。 */
export interface ParseResult {
  /** 全部正文片段按序拼接。 */
  content: string;
  /** 全部思考片段按序拼接。 */
  reasoning: string;
  /** 按出现顺序排列的工具调用结果。 */
  toolCalls: ToolCallResult[];
  issues: ParseIssue[];
  totalChars: number;
}

/** 可喂给解析器的数据块：字符串、UTF-8 字节（Buffer/Uint8Array）或 ArrayBuffer 视图。 */
export type StreamChunk = string | Uint8Array | ArrayBuffer | ArrayBufferView;

export interface ParserOptions {
  /** 视为思考片段的标签名（不含尖括号），默认 ['think', 'thinking']。 */
  thinkTags?: string[];
  /** 视为工具调用的标签名，默认 ['tool_call']。 */
  toolTags?: string[];
  /** 标签名匹配是否区分大小写，默认 false（大小写不敏感）。 */
  caseSensitive?: boolean;
  /**
   * 单个标签头部允许的最大字符数。超过后按普通文本降级，
   * 保证畸形超长 `<...` 不会撑爆内存。默认 65536。
   */
  maxTagHead?: number;
}

export type Channel = 'content' | 'reasoning';
