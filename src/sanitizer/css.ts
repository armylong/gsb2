import type { RiskLedger } from './risks';
import type { SanitizeStats } from './types';
type CtxLedger = RiskLedger;
import { truncateBytes } from './util';

export interface CssContext {
  uid: string;
  /** Selector that uniquely identifies the mounted SVG root, e.g. `#svgroot-ab12`. */
  rootSelector: string;
  ledger: RiskLedger;
  keyframes: Map<string, string>;
  limits: { maxCssBytes: number };
  stats: SanitizeStats;
  idMap: Map<string, string>;
  classMap: Map<string, string>;
}

const DATA_IMAGE = /^data:image\/(?:png|jpe?g|gif|webp|avif)[;,]/i;

const HIJACK_PROPERTIES = new Set([
  'position', 'z-index', 'inset', 'top', 'right', 'bottom', 'left', 'float', 'clear',
  'zoom', 'behavior', '-moz-binding', 'binding', 'src', 'content', 'cursor',
]);

/** Split on a separator, ignoring separators inside strings, url() and brackets. */
function splitTop(input: string, separator: string, maxParts = 8192): string[] {
  const parts: string[] = [];
  let depth = 0;
  let bracket = 0;
  let quote: string | null = null;
  let start = 0;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (quote) {
      if (ch === '\\') i++;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '(') depth++;
    else if (ch === ')') depth = Math.max(0, depth - 1);
    else if (ch === '[') bracket++;
    else if (ch === ']') bracket = Math.max(0, bracket - 1);
    else if (ch === separator && depth === 0 && bracket === 0) {
      parts.push(input.slice(start, i));
      start = i + 1;
      if (parts.length >= maxParts) {
        parts.push(input.slice(i + 1));
        return parts;
      }
    }
  }
  parts.push(input.slice(start));
  return parts;
}

function matchBrace(input: string, open: number): number {
  let depth = 0;
  let quote: string | null = null;
  for (let i = open; i < input.length; i++) {
    const ch = input[i];
    if (quote) {
      if (ch === '\\') i++;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

interface StatementEnd {
  index: number;
  kind: '{' | ';' | '}' | 'eof';
}

function findStatementEnd(input: string, from: number): StatementEnd {
  let depth = 0;
  let quote: string | null = null;
  for (let i = from; i < input.length; i++) {
    const ch = input[i];
    if (quote) {
      if (ch === '\\') i++;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '(') depth++;
    else if (ch === ')') depth = Math.max(0, depth - 1);
    else if (depth === 0 && (ch === '{' || ch === ';' || ch === '}')) {
      return { index: i, kind: ch };
    }
  }
  return { index: input.length, kind: 'eof' };
}

/** Rewrite `#id` / `.class` tokens and attribute-selector values in place. */
function rewriteSelectorTokens(selector: string, ctx: CssContext): string {
  let out = '';
  let i = 0;
  while (i < selector.length) {
    const ch = selector[i];
    if (ch === '#' || ch === '.') {
      let j = i + 1;
      while (j < selector.length && /[A-Za-z0-9_\-\u0080-\uFFFF]/.test(selector[j])) j++;
      const name = selector.slice(i + 1, j);
      if (!name) return '';
      const mapped = ch === '#'
        ? ctx.idMap.get(name) ?? name
        : ctx.classMap.get(name) ?? name;
      out += ch + mapped;
      i = j;
      continue;
    }
    if (ch === '[') {
      const close = selector.indexOf(']', i);
      if (close < 0) return '';
      out += rewriteAttributeSelector(selector.slice(i, close + 1), ctx);
      i = close + 1;
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}

function rewriteAttributeSelector(body: string, ctx: CssContext): string {
  const match = body.match(/^\[\s*([A-Za-z_][\w:\-]*)\s*(?:([~|^$*]?=)\s*(?:"([^"]*)"|'([^']*)')?\s*(i|s)?)?\s*\]$/);
  if (!match) return body;
  const [, name, op, dq, sq, flag] = match;
  if (!op) return body;
  const value = (dq ?? sq ?? '').trim();
  const local = name.toLowerCase();
  let mapped = value;
  if (local === 'id') mapped = ctx.idMap.get(value) ?? value;
  else if (local === 'class') {
    mapped = value.split(/\s+/).map((token) => ctx.classMap.get(token) ?? token).join(' ');
  }
  return `[${name}${op}"${mapped}"${flag ? ` ${flag}` : ''}]`;
}

/**
 * Scope one complex selector to the mounted SVG root. Anything that could
 * reach outside the root (page selectors, CSS escapes, :has(), :host) is
 * rejected by returning an empty string.
 */
export function scopeSelector(rawSelector: string, ctx: CssContext): string {
  const selector = rawSelector.trim();
  if (!selector) return '';
  if (selector.length > 4096) return '';
  if (/[\\@&]/.test(selector)) return '';
  if (/::?(?:has|host|host-context|slotted|part|global)\b/i.test(selector)) return '';
  if (/url\s*\(|expression\s*\(|javascript\s*:|behavior\s*:/i.test(selector)) return '';
  if (/(?:^|[\s,>+~])(?:html|body|head)(?=$|[\s,.#:[>+~])/i.test(selector)) return '';

  // `:root` refers to the SVG document root.
  if (selector === ':root') return ctx.rootSelector;
  if (selector.startsWith(':root')) return ctx.rootSelector + selector.slice(6).replace(/^[\s>+~]*/, (m) => ` ${m.trim()} `).trim();

  const rewritten = rewriteSelectorTokens(selector, ctx);
  if (!rewritten) return '';

  // A selector on the root element itself (`svg`, `svg > g`, `svg path`).
  const rootMatch = rewritten.match(/^svg(?=$|[\s>+~.#:[,])/);
  if (rootMatch) {
    return ctx.rootSelector + rewritten.slice(3);
  }
  if (rewritten === '*' || rewritten.startsWith('*')) {
    if (rewritten === '*') return `${ctx.rootSelector}, ${ctx.rootSelector} *`;
    return `${ctx.rootSelector} ${rewritten}`;
  }
  return `${ctx.rootSelector} ${rewritten}`;
}

/** Scan a declaration value for url() and rewrite internal references. */
function sanitizeUrls(value: string, ctx: CssContext, property: string): string | null {
  let rejected = false;
  const urlRe = /url\s*\(\s*(?:"([^"]*)"|'([^']*)'|([^)'"\s]*))\s*\)/gi;
  const replaced = value.replace(urlRe, (_all, dq: string | undefined, sq: string | undefined, bare: string | undefined) => {
    const target = (dq ?? sq ?? bare ?? '').trim();
    const compact = target.replace(/[\u0000-\u0020\u007f-\u009f]/g, '');
    if (!compact) return '';
    if (/^(?:javascript|vbscript|expression)\s*:/i.test(compact)) {
      ctx.ledger.add('dangerous-protocol', {
        action: 'removed', detail: 'CSS url() 中包含脚本协议', snippet: target,
        element: 'style', attribute: property,
      });
      rejected = true;
      return '';
    }
    if (/^data\s*:/i.test(compact)) {
      if (DATA_IMAGE.test(compact)) return `url("${target}")`;
      ctx.ledger.add('external-resource', {
        action: 'removed', detail: 'CSS url() 中内嵌非图片 data 资源', snippet: target,
        element: 'style', attribute: property,
      });
      rejected = true;
      return '';
    }
    if (compact.startsWith('#')) {
      const id = compact.slice(1);
      const mapped = ctx.idMap.get(id) ?? id;
      return `url(#${mapped})`;
    }
    ctx.ledger.add('external-resource', {
      action: 'removed', detail: 'CSS url() 指向外部资源', snippet: target,
      element: 'style', attribute: property,
    });
    rejected = true;
    return '';
  });
  if (rejected) return null;
  if (/^(?:javascript|vbscript|expression)\s*:/i.test(value.replace(/\s/g, ''))) return null;
  return replaced;
}

const ANIMATION_KEYWORDS = /^(?:none|linear|ease|ease-in|ease-out|ease-in-out|step-start|step-end|infinite|normal|reverse|alternate|alternate-reverse|forwards|backwards|both|running|paused|inherit|initial|unset|revert)$/i;

function rewriteAnimationNames(value: string, ctx: CssContext): string {
  return value.replace(/(^|[\s,])([-A-Za-z_][-A-Za-z0-9_]*)(?=$|[\s,])/g, (full, pre: string, name: string) => {
    if (ANIMATION_KEYWORDS.test(name)) return full;
    const mapped = ctx.keyframes.get(name);
    return mapped ? `${pre}${mapped}` : full;
  });
}

/** Sanitize a CSS declaration block (no braces); returns `prop:value;...`. */
export function sanitizeDeclarations(block: string, ctx: CssContext): string {
  const kept: string[] = [];
  for (const raw of splitTop(block, ';')) {
    const decl = raw.trim();
    if (!decl) continue;
    const colon = decl.indexOf(':');
    if (colon < 0) {
      ctx.stats.styleDeclarationsRemoved++;
      ctx.ledger.add('css-property', { action: 'removed', detail: '无法解析的样式声明', snippet: decl, severity: 'low' });
      continue;
    }
    const property = decl.slice(0, colon).trim();
    const value = decl.slice(colon + 1).trim();
    const lower = property.toLowerCase();
    if (!/^(?:--[A-Za-z0-9_\-]+|-?[A-Za-z][A-Za-z0-9\-]*)$/.test(property)) {
      ctx.stats.styleDeclarationsRemoved++;
      ctx.ledger.add('css-property', { action: 'removed', detail: '非法样式属性名', snippet: decl });
      continue;
    }
    if (!lower.startsWith('--') && HIJACK_PROPERTIES.has(lower)) {
      ctx.stats.styleDeclarationsRemoved++;
      ctx.ledger.add('css-property', {
        action: 'removed', detail: `可能导致页面布局劫持的样式属性 ${property}`, snippet: decl,
        element: 'style', attribute: property,
      });
      continue;
    }
    if (/expression\s*\(/i.test(value)) {
      ctx.stats.styleDeclarationsRemoved++;
      ctx.ledger.add('css-property', { action: 'removed', detail: 'IE expression() 脚本表达式', snippet: decl, element: 'style', attribute: property });
      continue;
    }
    if (/data\s*:/i.test(value) && !/url\s*\(/i.test(value)) {
      // Bare data URIs never belong in a CSS declaration value; the `;` inside
      // them would also break declaration splitting.
      ctx.stats.styleDeclarationsRemoved++;
      ctx.ledger.add('data-uri', {
        action: 'removed',
        detail: '样式声明中出现裸 data URI（非 url() 形式），已剥离',
        snippet: decl,
        element: 'style',
        attribute: property,
        severity: 'high',
      });
      continue;
    }
    const checked = sanitizeUrls(value, ctx, property);
    if (checked === null) {
      ctx.stats.styleDeclarationsRemoved++;
      continue;
    }
    let safeValue = checked;
    if (lower.startsWith('--')) {
      // Custom properties may still smuggle a protocol through escapes/var().
      if (/var\s*\(|javascript|expression|@import|image-set/i.test(safeValue)) {
        ctx.stats.styleDeclarationsRemoved++;
        ctx.ledger.add('css-property', { action: 'removed', detail: '自定义属性携带可执行引用', snippet: decl, element: 'style', attribute: property });
        continue;
      }
      safeValue = safeValue.replace(/\\([0-9a-f]{1,6}\s?)/gi, '').slice(0, 256);
    }
    if (/animation|transition/i.test(lower)) safeValue = rewriteAnimationNames(safeValue, ctx);
    // Braces have no meaning inside a declaration; strip them so an inline
    // style can never look like a rule boundary to a lenient CSS parser.
    safeValue = safeValue.replace(/[{}]/g, '').replace(/!\s*important/gi, '');
    kept.push(`${property}:${safeValue}`);
  }
  return kept.join(';');
}

function sanitizeKeyframes(body: string, ctx: CssContext): string {
  const frames: string[] = [];
  for (const rawFrame of splitTop(body, '}')) {
    const frame = rawFrame.trim();
    if (!frame) continue;
    const open = frame.indexOf('{');
    if (open < 0) {
      ctx.ledger.add('css-at-rule', { action: 'removed', detail: '关键帧缺少声明块', snippet: frame, element: 'style' });
      continue;
    }
    const selector = frame.slice(0, open).trim();
    if (!/^(?:from|to|[\d.]+%)(?:\s*,\s*(?:from|to|[\d.]+%))*$/i.test(selector)) {
      ctx.ledger.add('css-at-rule', { action: 'removed', detail: '关键帧选择器非法', snippet: selector, element: 'style' });
      continue;
    }
    const declarations = sanitizeDeclarations(frame.slice(open + 1), ctx);
    if (!declarations) continue;
    ctx.stats.styleRules++;
    frames.push(`${selector}{${declarations}}`);
  }
  return frames.join('');
}

function sanitizeAtRule(head: string, body: string | null, ctx: CssContext, depth: number): string {
  const name = head.slice(1).split(/[\s(]/, 1)[0].toLowerCase();
  if (name === 'media' || name === 'supports') {
    if (body === null) return '';
    // The prelude itself must be inert: no url(), no protocols, no escapes.
    // `head` still carries its leading `@media`/`@supports`, so test only the
    // condition part after the at-keyword.
    const condition = head.replace(/^@(?:media|supports)/i, '');
    if (/url\s*\(|javascript|vbscript|expression|@/i.test(condition) || condition.includes('\\')) {
      ctx.ledger.add('css-at-rule', {
        action: 'removed',
        detail: `@${name} 条件中出现危险表达式，整块规则被剥离`,
        snippet: head,
        element: 'style',
        severity: 'high',
      });
      return '';
    }
    const inner = sanitizeStyleSheet(body, ctx, depth + 1);
    return inner.trim() ? `${head}{${inner}}` : '';
  }
  if (name === 'keyframes' || name === '-webkit-keyframes') {
    const rawName = head.replace(/^@(?:-webkit-)?keyframes\s+/i, '').trim().replace(/^["']|["']$/g, '');
    if (!/^[-A-Za-z_][-A-Za-z0-9_]*$/.test(rawName)) {
      ctx.ledger.add('css-at-rule', { action: 'removed', detail: '关键帧名称非法', snippet: head, element: 'style' });
      return '';
    }
    const mapped = ctx.keyframes.get(rawName) ?? rawName;
    const frames = body === null ? '' : sanitizeKeyframes(body, ctx);
    return frames ? `@${name} ${mapped}{${frames}}` : '';
  }
  const isImport = name === 'import';
  const isFontFace = name === 'font-face';
  const category: Parameters<CtxLedger['add']>[0] = isFontFace
    ? 'external-font'
    : isImport
      ? 'external-stylesheet'
      : 'css-at-rule';
  ctx.ledger.add(category, {
    action: 'removed',
    detail: isImport ? '@import 外部样式导入' : isFontFace ? '@font-face 外部字体加载被剥离' : `@${name} 规则被剥离`,
    snippet: head,
    element: 'style',
    severity: isImport || isFontFace ? 'high' : name === 'charset' || name === 'namespace' ? 'low' : 'medium',
  });
  return '';
}

/** Sanitize a full style sheet and scope every rule to the mounted root. */
export function sanitizeStyleSheet(css: string, ctx: CssContext, depth = 0): string {
  if (depth > 4) return '';
  const src = truncateBytes(css.replace(/\/\*[\s\S]*?\*\//g, ' '), ctx.limits.maxCssBytes);
  const out: string[] = [];
  let i = 0;
  while (i < src.length) {
    while (i < src.length && /\s/.test(src[i])) i++;
    if (i >= src.length) break;
    const stmt = findStatementEnd(src, i);
    if (stmt.kind === '}') {
      i = stmt.index + 1;
      continue;
    }
    if (stmt.kind === 'eof') break;
    const head = src.slice(i, stmt.index).trim();
    if (stmt.kind === ';') {
      if (head.startsWith('@')) sanitizeAtRule(head, null, ctx, depth);
      else if (head) {
        ctx.ledger.add('css-at-rule', { action: 'removed', detail: '游离样式声明被剥离', snippet: head, element: 'style', severity: 'low' });
      }
      i = stmt.index + 1;
      continue;
    }
    const close = matchBrace(src, stmt.index);
    if (close < 0) {
      ctx.ledger.add('malformed', { action: 'removed', detail: 'CSS 规则块未闭合，后续内容被丢弃', snippet: head, element: 'style' });
      break;
    }
    const body = src.slice(stmt.index + 1, close);
    if (head.startsWith('@')) {
      out.push(sanitizeAtRule(head, body, ctx, depth));
    } else {
      const selectors = splitTop(head, ',');
      const scoped: string[] = [];
      for (const selector of selectors) {
        const scopedSelector = scopeSelector(selector, ctx);
        if (scopedSelector) {
          scoped.push(scopedSelector);
          continue;
        }
        if (!selector.trim()) continue;
        if (/[\\@]/.test(selector)) {
          // Backslash escapes and at-signs let a selector spell out another
          // element name; nothing legitimate in signage CSS needs them.
          ctx.ledger.add('css-escape', {
            action: 'removed',
            detail: '选择器使用 CSS 转义或 @ 符号，无法安全作用域化',
            snippet: selector,
            element: 'style',
            severity: 'medium',
          });
        } else {
          ctx.ledger.add('style-scope', {
            action: 'removed', detail: '可能逃逸标识作用域的样式选择器', snippet: selector, element: 'style',
          });
        }
      }
      const declarations = sanitizeDeclarations(body, ctx);
      if (scoped.length && declarations) {
        ctx.stats.styleRules++;
        out.push(`${scoped.join(',')}{${declarations}}`);
      } else if (scoped.length) {
        ctx.ledger.add('css-property', { action: 'removed', detail: '规则内所有声明被剥离', snippet: head, element: 'style', severity: 'low' });
      }
    }
    i = close + 1;
  }
  return out.join('');
}

/** Collect keyframes names before the main walk so references resolve. */
export function collectKeyframes(css: string): string[] {
  const names: string[] = [];
  const re = /@(?:-webkit-)?keyframes\s+([-A-Za-z_][-A-Za-z0-9_]*)/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(css))) names.push(match[1]);
  return names;
}

/** Declaration-level entry point used for inline `style="..."` attributes. */
export function sanitizeInlineStyleValue(style: string, ctx: CssContext): string {
  if (style.length > 16384) style = truncateBytes(style, 16384);
  return sanitizeDeclarations(style, ctx);
}
