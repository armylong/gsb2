/**
 * 自研 HTML 安全净化器(不依赖任何第三方净化库)。
 *
 * 核心思路(三道防线):
 *  1. 用浏览器自己的 HTML 解析器(DOMParser,不执行脚本)把输入解析成 DOM,
 *     所有浏览器解析差异(命名空间切换、畸形闭合、原始文本元素、注释截断等)
 *     在这一步被"坍缩"成唯一确定的树结构 —— 攻击者构造的解析歧义到此为止。
 *  2. 白名单遍历:只保留公告排版所需的标签与属性,命名空间非 HTML 的一律剔除,
 *     原始文本/可执行/表单类元素连同子树整体丢弃,其余未知标签拆壳保留文本。
 *  3. 自研序列化器重新输出:标签名来自硬编码常量,文本与属性值全部转义。
 *     输出中不存在任何原始文本上下文、外部命名空间或未转义断点,
 *     因此再次经浏览器解析+序列化不会衍生新节点 —— 严格幂等。
 */

export type RiskKind =
  | 'element-removed' // 危险元素连同子树整体移除
  | 'element-unwrapped' // 未知元素拆壳(保留内部文本)
  | 'namespace-removed' // 非 HTML 命名空间(svg/math 等)移除
  | 'attribute-removed' // 危险/未授权属性移除
  | 'attribute-sanitized' // 属性值被改写(如 URL 协议拦截)
  | 'comment-removed' // 注释移除
  | 'node-removed'; // 其他节点(处理指令/CDATA/DOCTYPE 等)

export interface RiskItem {
  kind: RiskKind;
  tag?: string;
  attribute?: string;
  reason: string;
  /** 被处理内容的截断快照,用于风控明细展示 */
  snippet: string;
}

export interface SanitizeResult {
  /** 净化后的安全 HTML(可直接 innerHTML 挂载) */
  html: string;
  /** 风控明细 */
  risks: RiskItem[];
  /** 幂等校验:净化输出再次净化结果是否完全一致 */
  idempotent: boolean;
  /** 达到不动点所用的轮数(正常应为 1) */
  rounds: number;
}

const HTML_NS = 'http://www.w3.org/1999/xhtml';

/** 允许保留的元素 -> 该元素额外允许的属性(全局属性之外) */
const ALLOWED_ELEMENTS: Readonly<Record<string, readonly string[]>> = {
  // 标题与段落
  h1: [], h2: [], h3: [], h4: [], h5: [], h6: [],
  p: [], div: [], span: [], br: [], hr: [],
  // 行内语义
  strong: [], b: [], em: [], i: [], u: [], s: [], del: [], ins: [],
  mark: [], small: [], sub: [], sup: [], abbr: ['title'], time: ['datetime'],
  // 引用
  blockquote: ['cite'], q: ['cite'], cite: [],
  // 代码
  pre: [], code: [], kbd: [], samp: [], var: [],
  // 列表
  ul: [], ol: ['start', 'type', 'reversed'], li: ['value'],
  dl: [], dt: [], dd: [],
  // 表格
  table: [], caption: [], thead: [], tbody: [], tfoot: [],
  tr: [], th: ['colspan', 'rowspan'], td: ['colspan', 'rowspan'],
  colgroup: ['span'], col: ['span'],
  // 链接(唯一可带 URL 的元素)
  a: ['href', 'title'],
  // 图文容器(不允许 img 本体,公告无需外链图片,根除图片类攻击面)
  figure: [], figcaption: [],
};

/** 所有元素都允许的安全属性(不含 id/name,防 DOM clobbering) */
const GLOBAL_ATTRIBUTES = new Set(['class', 'dir', 'lang', 'title']);

/**
 * 危险元素:连同子树整体丢弃。
 * 涵盖:可执行脚本、样式(可外联/可 expression)、原始文本元素(RCDATA/rawtext,
 * 是"原始文本上下文逃逸"类变异的温床)、嵌入式内容、表单(表单劫持)、
 * 文档级元素(base/meta/link 可劫持相对 URL 与刷新跳转)。
 */
const DROP_WITH_CONTENT = new Set([
  'script', 'style', 'link', 'meta', 'base',
  'iframe', 'frame', 'frameset', 'object', 'embed', 'applet', 'param',
  'textarea', 'title', 'xmp', 'plaintext', 'noembed', 'noframes', 'noscript',
  'template', 'slot',
  'form', 'input', 'button', 'select', 'option', 'optgroup', 'datalist',
  'textarea', 'output', 'keygen', 'isindex',
  'audio', 'video', 'source', 'track', 'picture', 'img', 'image',
  'svg', 'math', 'annotation-xml', 'foreignobject',
  'marquee', 'blink',
  'portal', 'fencedframe',
]);

/** 允许的元素属性值协议(仅用于 a[href]) */
const ALLOWED_PROTOCOLS = new Set(['http:', 'https:', 'mailto:', 'tel:']);

/** 序列化时无闭合标签的 void 元素(仅取白名单内的) */
const VOID_ELEMENTS = new Set(['br', 'hr', 'col']);

const MAX_SNIPPET = 120;

function truncate(s: string): string {
  const oneLine = s.replace(/\s+/g, ' ').trim();
  return oneLine.length > MAX_SNIPPET ? oneLine.slice(0, MAX_SNIPPET) + '…' : oneLine;
}

/** 文本节点转义:& < > 全部实体化,杜绝任何标签边界逃逸 */
function escapeText(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/** 属性值转义:在文本转义基础上追加引号与反引号,杜绝属性上下文逃逸 */
function escapeAttr(s: string): string {
  return escapeText(s)
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
    .replace(/`/g, '&#96;');
}

/**
 * URL 协议校验。
 * 浏览器在解析 URL 时会忽略 scheme 中的制表符/换行等控制字符,
 * 因此先剥离全部控制字符与空白(含软连字符、零宽字符)再判定,
 * 可防御 "java\tscript:"、"&#x6a;avascript:"(实体已在解析期解码)等混淆。
 */
function sanitizeUrl(raw: string): string | null {
  // 剥离 ASCII 控制字符、空白、DEL、软连字符与零宽字符
  const normalized = raw.replace(
    /[\u0000-\u0020\u007F\u00AD\u200B-\u200F\u2060\uFEFF]/g,
    '',
  );
  const schemeMatch = /^([a-zA-Z][a-zA-Z0-9+.-]*):/.exec(normalized);
  if (schemeMatch) {
    const scheme = schemeMatch[1].toLowerCase() + ':';
    if (!ALLOWED_PROTOCOLS.has(scheme)) return null;
  }
  // 无 scheme:相对路径、锚点、协议相对(//host,继承 https)均安全
  return raw.trim();
}

/** 数值型属性校验(colspan/rowspan/span/start/value 等) */
function sanitizeInt(raw: string, min: number, max: number): string | null {
  if (!/^-?\d{1,6}$/.test(raw.trim())) return null;
  const n = parseInt(raw.trim(), 10);
  if (Number.isNaN(n) || n < min || n > max) return null;
  return String(n);
}

/** ol[type] 枚举校验 */
function sanitizeOlType(raw: string): string | null {
  const v = raw.trim();
  return ['1', 'a', 'A', 'i', 'I'].includes(v) ? v : null;
}

/** time[datetime] 仅允许日期时间字符集 */
function sanitizeDatetime(raw: string): string | null {
  const v = raw.trim();
  return /^[\d\sTtZz:.,+\-/Ww-]{1,40}$/.test(v) ? v : null;
}

interface Ctx {
  risks: RiskItem[];
}

function pushRisk(ctx: Ctx, item: RiskItem): void {
  if (ctx.risks.length < 5000) ctx.risks.push(item); // 防御畸形超大输入撑爆内存
}

function serializeAttributes(el: Element, tag: string, ctx: Ctx): string {
  const allowedForTag = new Set([...(ALLOWED_ELEMENTS[tag] ?? []), ...GLOBAL_ATTRIBUTES]);
  let out = '';
  for (const attr of Array.from(el.attributes)) {
    const name = attr.name.toLowerCase();
    const value = attr.value;
    const snippet = truncate(`${tag} ${name}="${value}"`);

    // 事件处理器(on* 全家族,含大小写/空白伪装,解析器已归一化属性名)
    if (name.startsWith('on')) {
      pushRisk(ctx, { kind: 'attribute-removed', tag, attribute: name, reason: '事件处理器属性(on*),可执行脚本', snippet });
      continue;
    }
    // 未授权属性(含 style:可外联请求/界面伪装;id/name:DOM clobbering)
    if (!allowedForTag.has(name)) {
      pushRisk(ctx, { kind: 'attribute-removed', tag, attribute: name, reason: '非白名单属性', snippet });
      continue;
    }
    // 值级校验
    let safeValue: string | null = value;
    if (name === 'href') {
      safeValue = sanitizeUrl(value);
      if (safeValue === null) {
        pushRisk(ctx, { kind: 'attribute-sanitized', tag, attribute: name, reason: 'URL 协议不在白名单(javascript:/data:/vbscript: 等),已移除', snippet });
        continue;
      }
      if (safeValue !== value) {
        pushRisk(ctx, { kind: 'attribute-sanitized', tag, attribute: name, reason: 'URL 已规范化(去除首尾空白)', snippet });
      }
    } else if (name === 'colspan' || name === 'rowspan' || name === 'span') {
      safeValue = sanitizeInt(value, 1, 1000);
      if (safeValue === null) {
        pushRisk(ctx, { kind: 'attribute-removed', tag, attribute: name, reason: '数值属性非法', snippet });
        continue;
      }
    } else if (name === 'start' || name === 'value') {
      safeValue = sanitizeInt(value, -99999, 99999);
      if (safeValue === null) {
        pushRisk(ctx, { kind: 'attribute-removed', tag, attribute: name, reason: '数值属性非法', snippet });
        continue;
      }
    } else if (name === 'type' && tag === 'ol') {
      safeValue = sanitizeOlType(value);
      if (safeValue === null) {
        pushRisk(ctx, { kind: 'attribute-removed', tag, attribute: name, reason: 'ol[type] 枚举非法', snippet });
        continue;
      }
    } else if (name === 'reversed') {
      safeValue = ''; // 布尔属性
    } else if (name === 'datetime') {
      safeValue = sanitizeDatetime(value);
      if (safeValue === null) {
        pushRisk(ctx, { kind: 'attribute-removed', tag, attribute: name, reason: 'datetime 格式非法', snippet });
        continue;
      }
    } else if (name === 'cite') {
      safeValue = sanitizeUrl(value);
      if (safeValue === null) {
        pushRisk(ctx, { kind: 'attribute-sanitized', tag, attribute: name, reason: 'cite URL 协议非法,已移除', snippet });
        continue;
      }
    } else if (name === 'dir') {
      const v = value.trim().toLowerCase();
      if (!['ltr', 'rtl', 'auto'].includes(v)) {
        pushRisk(ctx, { kind: 'attribute-removed', tag, attribute: name, reason: 'dir 取值非法', snippet });
        continue;
      }
      safeValue = v;
    }
    out += safeValue === '' ? ` ${name}` : ` ${name}="${escapeAttr(safeValue)}"`;
  }
  return out;
}

function serializeNode(node: Node, ctx: Ctx): string {
  switch (node.nodeType) {
    case Node.TEXT_NODE:
      return escapeText(node.nodeValue ?? '');
    case Node.ELEMENT_NODE:
      return serializeElement(node as Element, ctx);
    case Node.COMMENT_NODE:
      pushRisk(ctx, { kind: 'comment-removed', reason: 'HTML 注释(可用于条件注释/解析截断攻击)', snippet: truncate(node.nodeValue ?? '') });
      return '';
    default:
      pushRisk(ctx, { kind: 'node-removed', reason: `不支持的节点类型(${node.nodeType})`, snippet: truncate(node.nodeName) });
      return '';
  }
}

function serializeChildren(el: Element | DocumentFragment, ctx: Ctx): string {
  let out = '';
  for (const child of Array.from(el.childNodes)) {
    out += serializeNode(child, ctx);
  }
  return out;
}

function serializeElement(el: Element, ctx: Ctx): string {
  const ns = el.namespaceURI;
  const tag = el.localName.toLowerCase();
  const snippet = truncate(el.outerHTML?.slice(0, 200) ?? `<${tag}>`);

  // 防线一:非 HTML 命名空间(svg/math 及其派生)整体剔除 —— 命名空间混排反转无效
  if (ns !== HTML_NS) {
    pushRisk(ctx, { kind: 'namespace-removed', tag, reason: `非 HTML 命名空间(${ns ?? 'null'}),命名空间混淆风险`, snippet });
    return '';
  }
  // 防线二:危险元素连同子树丢弃 —— 原始文本逃逸/表单劫持/脚本载体无效
  if (DROP_WITH_CONTENT.has(tag)) {
    pushRisk(ctx, { kind: 'element-removed', tag, reason: '危险元素(脚本/样式/原始文本/嵌入/表单类),连同子树移除', snippet });
    return '';
  }
  // 白名单元素:重建标签(标签名来自常量表,与输入完全解耦)
  if (tag in ALLOWED_ELEMENTS) {
    const attrs = serializeAttributes(el, tag, ctx);
    if (VOID_ELEMENTS.has(tag)) return `<${tag}${attrs}>`;
    return `<${tag}${attrs}>${serializeChildren(el, ctx)}</${tag}>`;
  }
  // 未知元素:拆壳保留文本内容(不误伤正文,同时消灭未知标签语义)
  pushRisk(ctx, { kind: 'element-unwrapped', tag, reason: '未知元素,已拆壳保留文本内容', snippet });
  return serializeChildren(el, ctx);
}

/** 单轮净化:解析 -> 白名单遍历 -> 安全序列化 */
function sanitizeOnce(input: string): { html: string; risks: RiskItem[] } {
  const ctx: Ctx = { risks: [] };
  // DOMParser 不执行脚本、不发起请求,是安全的解析入口
  const doc = new DOMParser().parseFromString(input, 'text/html');
  const html = serializeChildren(doc.body, ctx);
  return { html, risks: ctx.risks };
}

/**
 * 净化入口。输出后再净化一次验证幂等(不动点),
 * 正常情况 1 轮即稳定;若浏览器解析差异导致漂移,最多迭代 3 轮取稳定值。
 */
export function sanitizeHtml(input: string): SanitizeResult {
  const first = sanitizeOnce(input);
  let html = first.html;
  let rounds = 1;
  let idempotent = false;
  for (let i = 0; i < 3; i++) {
    const again = sanitizeOnce(html);
    if (again.html === html) {
      idempotent = true;
      break;
    }
    html = again.html;
    rounds++;
  }
  return { html, risks: first.risks, idempotent, rounds };
}
