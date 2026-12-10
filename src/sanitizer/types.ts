export type Severity = 'high' | 'medium' | 'low' | 'info';

export type RiskCategory =
  | 'script-element'
  | 'event-attribute'
  | 'animation'
  | 'foreign-object'
  | 'embedded-object'
  | 'external-resource'
  | 'dangerous-protocol'
  | 'style-scope'
  | 'css-at-rule'
  | 'css-property'
  | 'cdata'
  | 'doctype-entity'
  | 'data-uri'
  | 'external-font'
  | 'external-stylesheet'
  | 'navigation'
  | 'comment-injection'
  | 'css-escape'
  | 'encoding-obfuscation'
  | 'nesting-depth'
  | 'duplicate-id'
  | 'numeric-abuse'
  | 'filter-abuse'
  | 'xml-declaration'
  | 'text-overflow'
  | 'reference-cycle'
  | 'reference-bomb'
  | 'namespace'
  | 'processing-instruction'
  | 'non-svg-root'
  | 'malformed'
  | 'size-limit'
  | 'unknown-element'
  | 'unknown-attribute';

export type RiskAction = 'removed' | 'rewritten' | 'neutralized' | 'blocked';

export interface RiskItem {
  category: RiskCategory;
  severity: Severity;
  label: string;
  action: RiskAction;
  element?: string;
  attribute?: string;
  detail: string;
  snippet?: string;
  /** How many identical findings were collapsed into this item. */
  count?: number;
}

export interface SanitizeStats {
  inputBytes: number;
  outputBytes: number;
  elementCount: number;
  attributeCount: number;
  droppedElements: number;
  droppedAttributes: number;
  rewrittenReferences: number;
  styleRules: number;
  styleDeclarationsRemoved: number;
}

export interface SanitizeLimits {
  maxInputBytes: number;
  maxElements: number;
  maxDepth: number;
  maxAttributesPerElement: number;
  maxCssBytes: number;
  maxRisks: number;
  maxExpansionNodes: number;
  maxTextNodeBytes: number;
  maxFilterPrimitives: number;
  maxNumericValue: number;
}

export interface SanitizeOptions {
  /** Stable id used to namespace ids, classes and scoped CSS. */
  uid?: string;
  limits?: Partial<SanitizeLimits>;
}

export interface SanitizeResult {
  ok: boolean;
  blockedReason?: string;
  /** Sanitized standalone SVG document (root element, no XML declaration). */
  svg: string;
  uid: string;
  risks: RiskItem[];
  stats: SanitizeStats;
  truncated: boolean;
}

export const DEFAULT_LIMITS: SanitizeLimits = {
  maxInputBytes: 4 * 1024 * 1024,
  maxElements: 20000,
  maxDepth: 64,
  maxAttributesPerElement: 256,
  maxCssBytes: 96 * 1024,
  maxRisks: 240,
  maxExpansionNodes: 120000,
  maxTextNodeBytes: 8 * 1024,
  maxFilterPrimitives: 48,
  maxNumericValue: 1e6,
};

export const CATEGORY_META: Record<RiskCategory, { label: string; severity: Severity }> = {
  'script-element': { label: '脚本节点', severity: 'high' },
  'event-attribute': { label: '事件属性', severity: 'high' },
  animation: { label: '动画劫持', severity: 'high' },
  'foreign-object': { label: '外来 HTML 对象', severity: 'high' },
  'embedded-object': { label: '嵌入对象', severity: 'high' },
  'external-resource': { label: '外部资源引用', severity: 'high' },
  'dangerous-protocol': { label: '危险协议', severity: 'high' },
  'style-scope': { label: '样式作用域改写', severity: 'medium' },
  'css-at-rule': { label: 'CSS 规则剥离', severity: 'medium' },
  'css-property': { label: 'CSS 属性剥离', severity: 'medium' },
  cdata: { label: 'CDATA 逃逸中和', severity: 'low' },
  'doctype-entity': { label: 'DTD / 实体剥离', severity: 'high' },
  'data-uri': { label: '不安全 data URI', severity: 'high' },
  'external-font': { label: '外部字体加载', severity: 'high' },
  'external-stylesheet': { label: '外部样式表导入', severity: 'high' },
  navigation: { label: '导航劫持', severity: 'high' },
  'comment-injection': { label: '注释注入', severity: 'low' },
  'encoding-obfuscation': { label: '实体编码混淆', severity: 'high' },
  'nesting-depth': { label: '嵌套深度超限', severity: 'high' },
  'css-escape': { label: 'CSS 转义混淆', severity: 'medium' },
  'duplicate-id': { label: '重复标识冲突', severity: 'medium' },
  'numeric-abuse': { label: '数值溢出防护', severity: 'medium' },
  'filter-abuse': { label: '滤镜链滥用', severity: 'medium' },
  'xml-declaration': { label: 'XML 声明剥离', severity: 'info' },
  'text-overflow': { label: '文本节点截断', severity: 'medium' },
  'reference-cycle': { label: '环形引用拆除', severity: 'high' },
  'reference-bomb': { label: '引用膨胀拆除', severity: 'high' },
  namespace: { label: '命名空间处理', severity: 'medium' },
  'processing-instruction': { label: '处理指令剥离', severity: 'medium' },
  'non-svg-root': { label: '非 SVG 根节点', severity: 'high' },
  malformed: { label: '畸形文档拦截', severity: 'high' },
  'size-limit': { label: '资源上限', severity: 'high' },
  'unknown-element': { label: '未知元素剥离', severity: 'low' },
  'unknown-attribute': { label: '未知属性剥离', severity: 'low' },
};
