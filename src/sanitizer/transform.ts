import { ALLOWED_ELEMENTS, ALLOWED_NAMESPACE_VALUES, isAllowedAttribute } from './allowlist';
import { sanitizeStyleSheet, sanitizeInlineStyleValue, collectKeyframes, type CssContext } from './css';
import { localName } from './graph';
import type { ParsedElement, ParsedNode } from './parser';
import type { RiskLedger } from './risks';
import { classifyUrl, searchUrls } from './search';
import type { BuildAttribute, BuildNode } from './serialize';
import type { SanitizeLimits, SanitizeStats } from './types';
import { normalizeSpace, shortSnippet, tokenList, truncateBytes, utf8Length } from './util';

export interface SanitizeContext {
  uid: string;
  rootId: string;
  ledger: RiskLedger;
  limits: SanitizeLimits;
  stats: SanitizeStats;
  idMap: Map<string, string>;
  classMap: Map<string, string>;
  keyframes: Map<string, string>;
  cycleIds: Set<string>;
  expansionIds: Set<string>;
}

const NAME_SAFE = /[^A-Za-z0-9_\-\u0080-\uFFFF]/g;

export function sanitizeIdentifier(raw: string, max = 72): string {
  const cleaned = raw.replace(NAME_SAFE, '_').slice(0, max);
  return cleaned || 'x';
}

export function namespacedId(raw: string, uid: string): string {
  return `${sanitizeIdentifier(raw)}__${uid}`;
}

/** Reserve every id/class/keyframes name before the main transform so forward refs resolve. */
export function reserveNames(root: ParsedElement, ctx: SanitizeContext): void {
  const visit = (node: ParsedElement): void => {
    if (localName(node) === 'style') {
      const text = node.children.map((c) => (c.type === 'text' ? c.value : '')).join('');
      for (const name of collectKeyframes(text)) {
        if (!ctx.keyframes.has(name)) ctx.keyframes.set(name, `kf_${sanitizeIdentifier(name)}__${ctx.uid}`);
      }
    }
    for (const attr of node.attrs) {
      const name = attr.name.toLowerCase();
      if (name === 'id') {
        const id = attr.value.trim();
        if (id && !ctx.idMap.has(id)) ctx.idMap.set(id, namespacedId(id, ctx.uid));
      } else if (name === 'class') {
        for (const token of tokenList(attr.value)) {
          if (!ctx.classMap.has(token)) ctx.classMap.set(token, `c_${sanitizeIdentifier(token)}__${ctx.uid}`);
        }
      }
    }
    for (const child of node.children) {
      if (child.type === 'element') visit(child);
    }
  };
  visit(root);

  // If the document root carries an id, an internal reference to it must point
  // at the mounted root id rather than a duplicate of the root.
  const rootId = root.attrs.find((a) => a.name.toLowerCase() === 'id')?.value.trim();
  if (rootId) {
    ctx.idMap.set(rootId, ctx.rootId);
    if (rootId !== ctx.rootId) {
      ctx.ledger.add('style-scope', {
        action: 'rewritten',
        detail: `根节点 id="${rootId}" 已并入挂载根标识`,
        element: 'svg',
        attribute: 'id',
        severity: 'info',
        snippet: rootId,
      });
    }
  }
}

/** Build the per-document sanitize context. */
export function createContext(
  uid: string,
  ledger: RiskLedger,
  limits: SanitizeLimits,
  stats: SanitizeStats,
): SanitizeContext {
  return {
    uid,
    rootId: `svgroot-${uid}`,
    ledger,
    limits,
    stats,
    idMap: new Map(),
    classMap: new Map(),
    keyframes: new Map(),
    cycleIds: new Set(),
    expansionIds: new Set(),
  };
}

const BLOCKED_ELEMENT_CATEGORY: Record<string, Parameters<RiskLedger['add']>[0]> = {
  script: 'script-element',
  animate: 'animation',
  animateTransform: 'animation',
  animateColor: 'animation',
  animateMotion: 'animation',
  set: 'animation',
  discard: 'animation',
  mpath: 'animation',
  foreignObject: 'foreign-object',
  iframe: 'embedded-object',
  embed: 'embedded-object',
  object: 'embedded-object',
  meta: 'embedded-object',
  link: 'embedded-object',
  base: 'embedded-object',
  img: 'embedded-object',
  template: 'embedded-object',
  noscript: 'embedded-object',
  a: 'embedded-object',
  form: 'embedded-object',
  input: 'embedded-object',
  button: 'embedded-object',
  textarea: 'embedded-object',
  select: 'embedded-object',
  audio: 'embedded-object',
  video: 'embedded-object',
  source: 'embedded-object',
  track: 'embedded-object',
  canvas: 'embedded-object',
  frame: 'embedded-object',
  frameset: 'embedded-object',
  xhtml: 'foreign-object',
};

/**
 * Core recursive transform. Returns the replacement node(s); null means the
 * element (and its subtree) is dropped entirely.
 */
export function transformNode(node: ParsedNode, ctx: SanitizeContext): BuildNode[] {
  if (node.type === 'text') {
    if (!node.value.trim()) return [];
    const bytes = utf8Length(node.value);
    if (bytes > ctx.limits.maxTextNodeBytes) {
      ctx.ledger.add('text-overflow', {
        action: 'rewritten',
        detail: `文本节点 ${bytes} 字节超过 ${ctx.limits.maxTextNodeBytes} 字节上限，已截断`,
        element: 'text',
        severity: 'medium',
      });
      ctx.stats.droppedAttributes += 0;
      return [{ text: truncateBytes(node.value, ctx.limits.maxTextNodeBytes) }];
    }
    return [{ text: node.value }];
  }
  if (node.type === 'pi') {
    ctx.ledger.add('processing-instruction', {
      action: 'removed',
      detail: '处理指令被剥离',
      element: `<?${node.target}?>`,
      snippet: node.value,
      severity: 'medium',
    });
    return [];
  }
  return transformElement(node, ctx);
}

export function transformElement(node: ParsedElement, ctx: SanitizeContext): BuildNode[] {
  const name = localName(node);
  const colon = node.name.indexOf(':');
  if (colon > 0) {
    const prefix = node.name.slice(0, colon).toLowerCase();
    if (!['svg', 'xlink', 'xml', 'ns0', 'ns1'].includes(prefix)) {
      ctx.ledger.add('namespace', {
        action: 'removed',
        detail: `非 SVG 命名空间元素 <${node.name}> 被移除`,
        element: node.name,
        severity: 'high',
        snippet: renderStartTag(node),
      });
      return [];
    }
  }
  if (!ALLOWED_ELEMENTS.has(name)) {
    const category = BLOCKED_ELEMENT_CATEGORY[name] ?? 'unknown-element';
    ctx.ledger.add(category, {
      action: 'removed',
      detail: describeBlocked(name),
      element: name,
      severity: category === 'unknown-element' ? 'low' : 'high',
      snippet: renderStartTag(node),
    });
    return [];
  }

  switch (name) {
    case 'style':
      return transformStyle(node, ctx);
    case 'use':
      return transformUse(node, ctx);
    case 'image':
      return transformImage(node, ctx);
    case 'svg':
      return buildElement(node, ctx, name);
    default:
      return transformDefault(node, ctx, name);
  }
}

function transformDefault(node: ParsedElement, ctx: SanitizeContext, name: string): BuildNode[] {
  const attrs = sanitizeAttributes(node, ctx);
  let children = transformChildren(node, ctx);
  if (name === 'filter') {
    const primitives = countFilterPrimitives(node);
    if (primitives > ctx.limits.maxFilterPrimitives) {
      ctx.ledger.add('filter-abuse', {
        action: 'neutralized',
        detail: `滤镜链包含 ${primitives} 个原语，超过 ${ctx.limits.maxFilterPrimitives} 个上限，多余原语被丢弃`,
        element: 'filter',
        severity: 'medium',
      });
      let seen = 0;
      children = children.filter((child) => {
        if ('name' in child && /^fe[A-Z]/.test((child as { name: string }).name)) {
          seen++;
          return seen <= ctx.limits.maxFilterPrimitives;
        }
        return true;
      });
    }
  }
  return [{ name, attrs, children }];
}

function countFilterPrimitives(node: ParsedElement): number {
  let count = 0;
  for (const child of node.children) {
    if (child.type !== 'element') continue;
    if (/^fe[A-Z]/.test(localName(child))) count++;
    count += countFilterPrimitives(child);
  }
  return count;
}

function transformChildren(node: ParsedElement, ctx: SanitizeContext): BuildNode[] {
  const out: BuildNode[] = [];
  for (const child of node.children) {
    out.push(...transformNode(child, ctx));
  }
  return out;
}

function buildElement(node: ParsedElement, ctx: SanitizeContext, name: string): BuildNode[] {
  const attrs = sanitizeAttributes(node, ctx);
  return [{ name, attrs, children: transformChildren(node, ctx) }];
}

function describeBlocked(name: string): string {
  if (name === 'script') return '脚本节点 <script> 被整体移除';
  if (/^(?:animate|animateTransform|animateColor|animateMotion|set|discard|mpath)$/i.test(name)) {
    return `动画节点 <${name}> 被整体移除，杜绝通过动画篡改 href/事件属性`;
  }
  if (name === 'a') return '可点击锚点被整体移除，杜绝 javascript: 导航';
  if (name === 'foreignObject') return '外来 HTML 容器 <foreignObject> 被整体移除';
  if (name === 'iframe' || name === 'frame' || name === 'frameset') return '嵌入框架被整体移除';
  if (name === 'embed' || name === 'object') return '嵌入对象被整体移除';
  if (name === 'form' || name === 'input' || name === 'button') return '表单元素被整体移除';
  if (name === 'audio' || name === 'video') return '媒体元素被整体移除';
  return `非 SVG 元素 <${name}> 被移除`;
}

function renderStartTag(node: ParsedElement): string {
  const attrs = node.attrs.slice(0, 4).map((a) => `${a.name}="${a.value}"`).join(' ');
  return `<${node.name}${attrs ? ` ${attrs}` : ''}>`;
}

function transformStyle(node: ParsedElement, ctx: SanitizeContext): BuildNode[] {
  const text = node.children.map((c) => (c.type === 'text' ? c.value : '')).join('');
  const cssCtx: CssContext = {
    uid: ctx.uid,
    rootSelector: `#${ctx.rootId}`,
    ledger: ctx.ledger,
    keyframes: ctx.keyframes,
    limits: { maxCssBytes: ctx.limits.maxCssBytes },
    stats: ctx.stats,
    idMap: ctx.idMap,
    classMap: ctx.classMap,
  };
  const css = sanitizeStyleSheet(text, cssCtx);
  if (!css.trim()) {
    ctx.ledger.add('css-at-rule', {
      action: 'removed',
      detail: '样式表全部内容被剥离',
      element: 'style',
      severity: 'low',
    });
    return [];
  }
  ctx.ledger.add('style-scope', {
    action: 'rewritten',
    detail: '样式表已重写并限定在当前标识作用域内',
    element: 'style',
    severity: 'info',
    snippet: shortSnippet(css, 120),
  });
  const attrs = sanitizeAttributes(node, ctx);
  return [{ name: 'style', attrs, children: [{ rawCss: css }] }];
}

function transformUse(node: ParsedElement, ctx: SanitizeContext): BuildNode[] {
  const hrefAttr = node.attrs.find((a) => /^(?:xlink:)?href$/i.test(a.name));
  if (!hrefAttr) {
    ctx.ledger.add('unknown-element', {
      action: 'removed',
      detail: '<use> 缺少 href 引用目标',
      element: 'use',
      severity: 'low',
    });
    return [];
  }
  const token = classifyUrl(hrefAttr.value, false);
  if (token.kind !== 'internal') {
    ctx.ledger.add(token.kind === 'dangerous' ? 'dangerous-protocol' : 'external-resource', {
      action: 'removed',
      detail: `<use> 引用了${token.kind === 'dangerous' ? '危险协议' : '非本地资源'}，节点被移除`,
      element: 'use',
      attribute: hrefAttr.name,
      snippet: hrefAttr.value,
      severity: 'high',
    });
    return [];
  }
  if (ctx.cycleIds.has(token.target)) {
    ctx.ledger.add('reference-cycle', {
      action: 'removed',
      detail: `<use> 引用了环形引用链上的 id="${token.target}"，节点被移除`,
      element: 'use',
      attribute: hrefAttr.name,
      severity: 'high',
    });
    return [];
  }
  if (ctx.expansionIds.has(token.target)) {
    ctx.ledger.add('reference-bomb', {
      action: 'removed',
      detail: `<use> 引用了高频展开目标 id="${token.target}"，节点被移除`,
      element: 'use',
      attribute: hrefAttr.name,
      severity: 'high',
    });
    return [];
  }
  const mapped = ctx.idMap.get(token.target) ?? namespacedId(token.target, ctx.uid);
  const attrs = sanitizeAttributes(node, ctx, { dropHrefAttributes: true });
  attrs.push({ name: 'href', value: `#${mapped}` });
  const children = transformChildren(node, ctx);
  return [{ name: 'use', attrs, children }];
}

function transformImage(node: ParsedElement, ctx: SanitizeContext): BuildNode[] {
  const attrs = sanitizeAttributes(node, ctx, { dropHrefAttributes: true });
  const hrefAttr = node.attrs.find((a) => /^(?:xlink:)?href$/i.test(a.name));
  if (!hrefAttr) {
    return [{ name: 'image', attrs, children: [] }];
  }
  const token = classifyUrl(hrefAttr.value, true);
  if (token.kind === 'data-image') {
    attrs.push({ name: 'href', value: token.target });
    ctx.ledger.add('external-resource', {
      action: 'neutralized',
      detail: '内嵌 raster data URI 予以保留（不可执行、不外联）',
      element: 'image',
      attribute: hrefAttr.name,
      severity: 'info',
      snippet: `${token.target.slice(0, 40)}…`,
    });
    return [{ name: 'image', attrs, children: [] }];
  }
  ctx.ledger.add(token.kind === 'dangerous' ? 'dangerous-protocol' : 'external-resource', {
    action: 'removed',
    detail: `<image> 的位图来源被移除，避免外部探测请求`,
    element: 'image',
    attribute: hrefAttr.name,
    snippet: hrefAttr.value,
    severity: 'high',
  });
  // Drop the whole element: an empty <image> is a useless network-less frame.
  return [];
}

interface AttrOptions {
  dropHrefAttributes?: boolean;
}

export function sanitizeAttributes(node: ParsedElement, ctx: SanitizeContext, options: AttrOptions = {}): BuildAttribute[] {
  const out: BuildAttribute[] = [];
  const element = localName(node);
  for (const attr of node.attrs) {
    const lower = attr.name.toLowerCase();

    if (lower.startsWith('xmlns')) {
      const uri = attr.value.trim();
      if (lower !== 'xmlns' && !ALLOWED_NAMESPACE_VALUES.has(uri)) {
        ctx.ledger.add('namespace', {
          action: 'removed',
          detail: `命名空间声明 ${attr.name} 指向非标准 URI，已移除`,
          element,
          attribute: attr.name,
          snippet: uri,
          severity: 'high',
        });
      }
      continue;
    }

    if (lower.startsWith('on') || lower === 'formaction' || lower === 'action') {
      ctx.ledger.add('event-attribute', {
        action: 'removed',
        detail: '事件处理器属性被移除，无法再执行脚本',
        element,
        attribute: attr.name,
        snippet: attr.value,
        severity: 'high',
      });
      continue;
    }

    if (options.dropHrefAttributes && /^(?:xlink:)?href$/i.test(attr.name)) continue;

    const attributeLocal = attr.name.includes(':') ? attr.name.slice(attr.name.indexOf(':') + 1).toLowerCase() : lower;
    if (attributeLocal === 'show' || attributeLocal === 'actuate' || attributeLocal === 'target') {
      ctx.ledger.add('navigation', {
        action: 'removed',
        detail: `导航控制属性 ${attr.name} 被移除，链接无法在浏览上下文间跳转`,
        element,
        attribute: attr.name,
        snippet: attr.value,
        severity: 'high',
      });
      continue;
    }

    const lowerName = attributeLocal;

    if (!isAllowedAttribute(attr.name)) {
      const category = unsafeAttributeCategory(lower);
      ctx.ledger.add(category, {
        action: 'removed',
        detail: `非 SVG 或危险属性 ${attr.name} 被移除`,
        element,
        attribute: attr.name,
        snippet: attr.value,
        severity: category === 'unknown-attribute' ? 'low' : 'medium',
      });
      continue;
    }


    if (lowerName === 'id') {
      const id = attr.value.trim();
      if (!id) continue;
      if (ctx.cycleIds.has(id) || ctx.expansionIds.has(id)) {
        // Strip ids on the cycle participants so later references cannot hit them.
        out.push({ name: 'id', value: `${namespacedId(id, ctx.uid)}_blocked` });
        continue;
      }
      out.push({ name: 'id', value: ctx.idMap.get(id) ?? namespacedId(id, ctx.uid) });
      continue;
    }

    if (lowerName === 'class') {
      const tokens = tokenList(attr.value).map((token) => ctx.classMap.get(token) ?? `c_${sanitizeIdentifier(token)}__${ctx.uid}`);
      if (tokens.length) out.push({ name: 'class', value: tokens.join(' ') });
      continue;
    }

    if (attr.name.toLowerCase() === 'xlink:href' || attr.name.toLowerCase() === 'href') {
      const rewritten = rewriteHref(attr.value, ctx, element, attr.name);
      if (rewritten) out.push({ name: 'href', value: rewritten });
      continue;
    }

    if (lowerName === 'style') {
      const inline = sanitizeInlineStyle(attr.value, ctx, element);
      if (inline) out.push({ name: 'style', value: inline });
      continue;
    }

    if (isReferenceAttr(lowerName) || /url\s*\(/i.test(attr.value)) {
      const rewritten = rewriteReferenceValue(attr.value, ctx, element, attr.name, lowerName);
      if (rewritten !== null) out.push({ name: attr.name, value: rewritten });
      continue;
    }

    const cleaned = cleanValue(attr.value, ctx, element, attr.name);
    if (cleaned !== null) out.push({ name: attr.name, value: cleaned });
  }
  return out;
}

/** Detect case variants of dangerous attribute names (`OnLoad`, `XLINK:Href`). */
const REFERENCE_ATTRS = new Set([
  'clip-path', 'mask', 'filter', 'marker-start', 'marker-mid', 'marker-end', 'fill', 'stroke',
  'color', 'flood-color', 'lighting-color',
]);

function isReferenceAttr(lower: string): boolean {
  return REFERENCE_ATTRS.has(lower);
}

function unsafeAttributeCategory(lower: string): 'embedded-object' | 'unknown-attribute' | 'external-resource' {
  if (lower === 'srcdoc' || lower === 'http-equiv' || lower === 'content' || lower === 'src' || lower === 'dynsrc' || lower === 'lowsrc' || lower === 'background') {
    return 'embedded-object';
  }
  if (lower === 'srcset' || lower === 'ping') return 'external-resource';
  return 'unknown-attribute';
}

function rewriteHref(value: string, ctx: SanitizeContext, element: string, attribute: string): string | null {
  const token = classifyUrl(value, false);
  if (token.kind === 'internal') {
    if (ctx.cycleIds.has(token.target) || ctx.expansionIds.has(token.target)) {
      ctx.ledger.add(ctx.cycleIds.has(token.target) ? 'reference-cycle' : 'reference-bomb', {
        action: 'removed',
        detail: '链接指向已拆除的引用目标，链接被移除',
        element,
        attribute,
        snippet: value,
        severity: 'high',
      });
      return null;
    }
    return `#${ctx.idMap.get(token.target) ?? namespacedId(token.target, ctx.uid)}`;
  }
  if (token.kind === 'empty') return null;
  ctx.ledger.add(token.kind === 'dangerous' ? 'dangerous-protocol' : 'external-resource', {
    action: 'removed',
    detail: `链接指向${token.kind === 'dangerous' ? '危险协议' : '外部资源'}，已移除`,
    element,
    attribute,
    snippet: value,
    severity: 'high',
  });
  return null;
}

function rewriteReferenceValue(value: string, ctx: SanitizeContext, element: string, attribute: string, lower: string): string | null {
  const urls = searchUrls(value, { bareHashIsRef: false });
  if (!urls.length) {
    return cleanValue(value, ctx, element, attribute);
  }
  let out = value;
  let rejected = false;
  // Replace from the end so indices stay valid.
  for (let i = urls.length - 1; i >= 0; i--) {
    const url = urls[i];
    let replacement = '';
    if (url.kind === 'internal') {
      if (ctx.cycleIds.has(url.target) || ctx.expansionIds.has(url.target)) {
        ctx.ledger.add(ctx.cycleIds.has(url.target) ? 'reference-cycle' : 'reference-bomb', {
          action: 'removed',
          detail: `属性 ${attribute} 引用了已拆除的 id="${url.target}"`,
          element,
          attribute,
          snippet: value,
          severity: 'high',
        });
        rejected = true;
      } else {
        replacement = `url(#${ctx.idMap.get(url.target) ?? namespacedId(url.target, ctx.uid)})`;
      }
    } else if (url.kind === 'data-image') {
      if (lower === 'filter' || lower === 'mask' || lower === 'clip-path') {
        replacement = '';
        rejected = true;
      } else {
        replacement = `url("${url.target}")`;
      }
    } else if (url.kind !== 'empty') {
      ctx.ledger.add(url.kind === 'dangerous' ? 'dangerous-protocol' : 'external-resource', {
        action: 'removed',
        detail: `属性 ${attribute} 引用了${url.kind === 'dangerous' ? '危险协议' : '外部资源'}`,
        element,
        attribute,
        snippet: value,
        severity: 'high',
      });
      rejected = true;
    }
    out = out.slice(0, url.from) + replacement + out.slice(url.to);
  }
  if (rejected) {
    // Preserve a safe paint fallback keyword, e.g. `url(#g) red` -> `red`.
    const remainder = out.replace(/url\s*\(\s*(?:"[^"]*"|'[^']*'|[^)]*)\s*\)/gi, ' ');
    const tokens = normalizeSpace(remainder).split(' ').filter(Boolean);
    const safeTokens = tokens.filter((t) => /^(?:none|currentColor|transparent|context-fill|context-stroke|(?:#[0-9a-f]+)|(?:rgba?\([^)]*\)|hsla?\([^)]*\))|[A-Za-z]+)$/i.test(t));
    if (!safeTokens.length) return null;
    return safeTokens.join(' ');
  }
  if (/javascript\s*:|vbscript\s*:|expression\s*\(/i.test(out)) {
    ctx.ledger.add('dangerous-protocol', {
      action: 'removed',
      detail: `属性 ${attribute} 中残留脚本式内容`,
      element,
      attribute,
      severity: 'high',
    });
    return null;
  }
  return out;
}

function cleanValue(value: string, ctx: SanitizeContext, element: string, attribute: string): string | null {
  const trimmed = value.trim();
  if (/data\s*:/i.test(trimmed)) {
    if (/^data\s*:\s*image\/(?:png|jpe?g|gif|webp|avif|bmp|x-icon)\s*[;,]/.test(trimmed) && CLONEABLE_DATA_ATTRS.has(attribute.toLowerCase())) {
      ctx.ledger.add('data-uri', {
        action: 'neutralized',
        detail: `属性 ${attribute} 中的位图 data URI 予以保留`,
        element,
        attribute,
        severity: 'info',
      });
      return trimmed;
    }
    ctx.ledger.add('data-uri', {
      action: 'removed',
      detail: `属性 ${attribute} 中的 data URI 被移除（可能隐藏脚本或外部探针）`,
      element,
      attribute,
      snippet: trimmed,
      severity: 'high',
    });
    return null;
  }
  const numeric = checkNumericAbuse(trimmed);
  if (numeric !== null) {
    ctx.ledger.add('numeric-abuse', {
      action: 'rewritten',
      detail: `属性 ${attribute} 的数值异常，已收敛`,
      element,
      attribute,
      snippet: trimmed,
      severity: 'medium',
    });
    return numeric;
  }
  if (/javascript\s*:|vbscript\s*:|expression\s*\(|data\s*:\s*text\/html|<\/?script/i.test(trimmed)) {
    ctx.ledger.add('dangerous-protocol', {
      action: 'removed',
      detail: `属性 ${attribute} 的值包含脚本式内容，已清空`,
      element,
      attribute,
      snippet: trimmed,
      severity: 'high',
    });
    return null;
  }
  if (/[<>]/.test(trimmed)) {
    ctx.ledger.add('malformed', {
      action: 'removed',
      detail: `属性 ${attribute} 的值包含标记字符，已清空`,
      element,
      attribute,
      snippet: trimmed,
      severity: 'medium',
    });
    return null;
  }
  return trimmed;
}

const CLONEABLE_DATA_ATTRS = new Set(['href', 'xlink:href']);

/**
 * Clamp absurd numeric literals anywhere in an attribute value. A transform
 * like `scale(1e999)` makes the whole shape leave the viewport, which is a
 * denial-of-service class of its own; huge negative coordinates can also make
 * some renderers allocate enormous surfaces.
 */
function checkNumericAbuse(value: string): string | null {
  const numbers = value.match(/[-+]?(?:\d+[\d._]*|[\d_]*\d)(?:[eE][-+]?\d+)?/g);
  if (!numbers) return null;
  let out = value;
  let touched = false;
  for (const raw of numbers) {
    const num = Number.parseFloat(raw.replace(/_/g, ''));
    const replacement = !Number.isFinite(num) ? '0' : Math.abs(num) > 1e6 ? String(Math.sign(num) * 1e6) : null;
    if (replacement === null) continue;
    touched = true;
    out = out.split(raw).join(replacement);
  }
  return touched ? out : null;
}

function sanitizeInlineStyle(style: string, ctx: SanitizeContext, element: string): string {
  const cssCtx: CssContext = {
    uid: ctx.uid,
    rootSelector: `#${ctx.rootId}`,
    ledger: ctx.ledger,
    keyframes: ctx.keyframes,
    limits: { maxCssBytes: Math.min(ctx.limits.maxCssBytes, 8192) },
    stats: ctx.stats,
    idMap: ctx.idMap,
    classMap: ctx.classMap,
  };
  const result = sanitizeInlineStyleValue(style, cssCtx);
  if (!result) {
    ctx.ledger.add('css-property', {
      action: 'removed',
      detail: '行内样式全部被剥离',
      element,
      severity: 'low',
    });
  }
  return result;
}

export { shortSnippet };
