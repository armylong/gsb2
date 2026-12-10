// CSS sanitizer + scope isolator.
//
// Pipeline: tokenize (comments dropped, escapes decoded) -> group into rules ->
// allow-list selectors and declarations -> validate every value against a
// grammar -> re-serialize canonical CSS with each selector scoped to the
// preview surface. Nothing is "cleaned in place": unsupported constructs are
// removed wholesale and recorded in the audit trail.
//
// Invariant (checked again on the emitted text by verifyOutput): the output
// contains no url(), no @import/@font-face, no attribute selectors, no
// positioning, no escapes and no global selectors.

import { tokenize, serializeIdent, type Token } from './tokenizer.ts';
import { validateDeclaration, DANGEROUS_PROPERTIES } from './values.ts';

export type Severity = 'critical' | 'high' | 'medium' | 'low' | 'info';

export interface Finding {
  category: string;
  severity: Severity;
  title: string;
  detail: string;
  raw: string;
}

export interface SanitizedRule {
  media: string | null;
  selector: string;
  declarations: { prop: string; value: string }[];
}

export interface SanitizedDecl {
  prop: string;
  value: string;
  raw: string;
  rule: string;
}

export interface SanitizeResult {
  css: string;
  rules: SanitizedRule[];
  findings: Finding[];
  declarations: SanitizedDecl[];
  stats: {
    inputLength: number;
    rulesAccepted: number;
    rulesRejected: number;
    declarationsAccepted: number;
    declarationsRejected: number;
    findings: number;
  };
  ok: boolean;
}

export const CATEGORY_TITLES: Record<string, string> = {
  'selector-escape': '选择器反斜杠编码伪装',
  'attribute-selector': '属性选择器侧信道套取',
  'global-scope-selector': '越界选择器 (全站元素)',
  'universal-selector': '通配选择器越界风险',
  'sibling-combinator': '兄弟组合器越界风险',
  'external-url': '字体 / 背景外联探针',
  'at-import-blocked': '非法 @import',
  'at-font-face-blocked': '字体外联 @font-face',
  'at-rule-blocked': '未放行的 @ 规则',
  'at-rule-obfuscated': '大小写/转义/注释伪装 @ 规则',
  'encoded-obfuscation': '反斜杠编码伪装关键字',
  'comment-split-keyword': '多层注释拆词',
  'dangerous-property': '危险属性',
  'overlay-positioning': '全屏遮挡 / 定位劫持',
  'visual-overlay': '视觉覆盖 / 混合模式',
  'interaction-hijack': '交互劫持',
  'global-override': '全局样式重置 (all)',
  'property-not-allowed': '未放行的属性',
  'custom-property': '自定义属性 (CSS 变量)',
  'dynamic-reference': '动态引用 var()/env()/attr()',
  'legacy-code-vector': '历史代码执行向量',
  'expression': 'expression() 代码执行向量',
  'value-not-allowed': '非法属性值',
  'negative-value': '负值逃逸 / 负外边距',
  'important-override': '!important 平台覆盖',
  'malformed-syntax': '畸形括号 / 语法',
  'control-characters': '控制字符 / 零宽字符',
  'oversized-input': '输入体积超限',
  'media-blocked': '非法媒体查询',
};

const SEVERITIES: Record<string, Severity> = {
  'selector-escape': 'high',
  'attribute-selector': 'critical',
  'global-scope-selector': 'critical',
  'universal-selector': 'high',
  'sibling-combinator': 'high',
  'external-url': 'critical',
  'at-import-blocked': 'critical',
  'at-font-face-blocked': 'critical',
  'at-rule-blocked': 'high',
  'at-rule-obfuscated': 'critical',
  'encoded-obfuscation': 'high',
  'comment-split-keyword': 'high',
  'dangerous-property': 'high',
  'overlay-positioning': 'critical',
  'visual-overlay': 'high',
  'interaction-hijack': 'high',
  'global-override': 'critical',
  'property-not-allowed': 'medium',
  'custom-property': 'medium',
  'dynamic-reference': 'high',
  'legacy-code-vector': 'critical',
  'expression': 'critical',
  'value-not-allowed': 'medium',
  'negative-value': 'high',
  'important-override': 'high',
  'malformed-syntax': 'medium',
  'control-characters': 'high',
  'oversized-input': 'medium',
  'media-blocked': 'medium',
};

export const MAX_INPUT = 64 * 1024;
const MAX_RULES = 400;
const MAX_DECLS = 24;
const MAX_SELECTORS = 24;
const MAX_NESTING = 2;

const SCOPE = '.skin-surface';

/** Elements a skin may target. Anything else risks matching foreign markup. */
const ALLOWED_ELEMENTS = new Set([
  'div', 'span', 'p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'input', 'button',
  'label', 'select', 'textarea', 'ul', 'ol', 'li', 'table', 'thead', 'tbody',
  'tr', 'td', 'th', 'caption', 'strong', 'em', 'b', 'i', 'small', 'code', 'pre',
  'article', 'section', 'header', 'footer', 'figure', 'figcaption', 'a',
]);

/** Elements whose selection reaches past the preview surface. */
const FOREIGN_ELEMENTS = new Set([
  'html', 'body', 'head', 'html5', 'frameset', 'applet', 'object', 'embed',
  'main', 'nav', 'aside', 'dialog', 'form', 'fieldset', 'legend',
]);

const ALLOWED_PSEUDO_CLASSES = new Set([
  'hover', 'focus', 'focus-visible', 'focus-within', 'active', 'disabled',
  'enabled', 'checked', 'first-child', 'last-child', 'first-of-type',
  'last-of-type', 'placeholder-shown', 'required', 'optional', 'read-only',
  'read-write', 'empty', 'valid', 'invalid',
]);

const ALLOWED_PSEUDO_ELEMENTS = new Set(['before', 'after', 'placeholder', 'selection', 'marker']);

const BLOCKED_PSEUDO_CLASSES = new Set([
  'root', 'host', 'host-context', 'global', 'scope', 'has', 'is', 'where',
  'matches', 'nth-child', 'nth-last-child', 'nth-of-type', 'nth-last-of-type',
  'part', 'slotted', 'dir', 'lang', 'state', 'defined', 'target', 'any-link',
  'link', 'visited', 'fullscreen', 'picture-in-picture', 'popover-open',
  'user-valid', 'user-invalid', 'autofill', 'open', 'closed', 'modal',
  'not',
]);

const DANGEROUS_PROPERTY_CATEGORY: Record<string, string> = {
  position: 'overlay-positioning', top: 'overlay-positioning', right: 'overlay-positioning',
  bottom: 'overlay-positioning', left: 'overlay-positioning', inset: 'overlay-positioning',
  'inset-block': 'overlay-positioning', 'inset-inline': 'overlay-positioning',
  'z-index': 'overlay-positioning', float: 'overlay-positioning', clear: 'overlay-positioning',
  transform: 'overlay-positioning', translate: 'overlay-positioning', rotate: 'overlay-positioning',
  scale: 'overlay-positioning', perspective: 'overlay-positioning',
  'transform-origin': 'overlay-positioning', 'offset-path': 'overlay-positioning',
  'offset-anchor': 'overlay-positioning', 'offset-distance': 'overlay-positioning',
  clip: 'overlay-positioning', 'clip-path': 'overlay-positioning', zoom: 'overlay-positioning',
  mask: 'visual-overlay', 'mask-image': 'visual-overlay', 'mask-border': 'visual-overlay',
  filter: 'visual-overlay', 'backdrop-filter': 'visual-overlay', 'mix-blend-mode': 'visual-overlay',
  isolation: 'visual-overlay', 'backface-visibility': 'visual-overlay',
  cursor: 'interaction-hijack', 'pointer-events': 'interaction-hijack',
  content: 'interaction-hijack', quotes: 'interaction-hijack', 'user-select': 'interaction-hijack',
  'touch-action': 'interaction-hijack', all: 'global-override',
  'list-style': 'external-url', 'list-style-image': 'external-url',
  behavior: 'legacy-code-vector', '-moz-binding': 'legacy-code-vector',
  src: 'external-url', 'unicode-range': 'external-url', 'background-image': 'external-url',
  background: 'external-url', 'background-attachment': 'external-url',
  'font-feature-settings': 'value-not-allowed', 'font-variation-settings': 'value-not-allowed',
};

const NEGATIVE_BLOCKED_PROPS = new Set([
  'margin', 'margin-top', 'margin-right', 'margin-bottom', 'margin-left',
  'padding', 'padding-top', 'padding-right', 'padding-bottom', 'padding-left',
  'width', 'height', 'min-width', 'min-height', 'max-width', 'max-height',
  'gap', 'row-gap', 'column-gap', 'font-size', 'border-width',
  'border-top-width', 'border-right-width', 'border-bottom-width', 'border-left-width',
  'outline-width', 'border-radius', 'line-height', 'opacity',
]);

export function finding(category: string, detail: string, raw: string): Finding {
  return {
    category,
    severity: SEVERITIES[category] ?? 'medium',
    title: CATEGORY_TITLES[category] ?? category,
    detail,
    raw: raw.length > 200 ? `${raw.slice(0, 197)}...` : raw,
  };
}

// ---------------------------------------------------------------------------
// Token list utilities

function stripWsTokens(tokens: Token[]): Token[] {
  let a = 0;
  let b = tokens.length;
  while (a < b && tokens[a].t === 'ws') a++;
  while (b > a && tokens[b - 1].t === 'ws') b--;
  return tokens.slice(a, b);
}

function splitTopLevel(tokens: Token[], kind: 'comma' | 'semicolon'): Token[][] {
  const parts: Token[][] = [];
  let cur: Token[] = [];
  let depth = 0;
  for (const tok of tokens) {
    if (tok.t === '(' || tok.t === 'function' || tok.t === '[') depth++;
    else if (tok.t === ')' || tok.t === ']') depth = Math.max(0, depth - 1);
    if (tok.t === kind && depth === 0) {
      parts.push(cur);
      cur = [];
    } else cur.push(tok);
  }
  parts.push(cur);
  return parts;
}

function parensUnbalanced(tokens: Token[]): boolean {
  let depth = 0;
  for (const tok of tokens) {
    if (tok.t === 'function') depth++;
    else if (tok.t === '(') return true; // a bare `(` is never legitimate here
    else if (tok.t === ')') {
      depth--;
      if (depth < 0) return true;
    }
  }
  return depth !== 0;
}

function findTopLevelColon(tokens: Token[]): number {
  let depth = 0;
  for (let k = 0; k < tokens.length; k++) {
    const tok = tokens[k];
    if (tok.t === '(' || tok.t === 'function' || tok.t === '[') depth++;
    else if (tok.t === ')' || tok.t === ']') depth--;
    else if (depth === 0 && tok.t === 'colon') return k;
  }
  return -1;
}

function findClosingParen(tokens: Token[]): number {
  let depth = 0;
  for (let k = 0; k < tokens.length; k++) {
    const tok = tokens[k];
    if (tok.t === '(' || tok.t === 'function') depth++;
    else if (tok.t === ')') {
      if (depth === 0) return k;
      depth--;
    }
  }
  return -1;
}

// ---------------------------------------------------------------------------
// Selector validation + canonicalization

type SelResult = { ok: true; value: string; notes?: Finding[] } | { ok: false; findings: Finding[] };

interface SimpleNode {
  kind: 'class' | 'id' | 'element' | 'pseudo-class' | 'pseudo-element' | 'not';
  name?: string;
  inner?: string;
}

function parseSelectorList(prelude: Token[], source: string, depth: number): SelResult {
  const groups = splitTopLevel(prelude, 'comma').map(stripWsTokens);
  const reject = (category: string, detail: string): SelResult => ({
    ok: false,
    findings: [finding(category, detail, rawRange(source, prelude))],
  });
  if (groups.length === 0 || groups.some((g) => g.length === 0)) return reject('malformed-syntax', '空选择器');
  if (groups.length > MAX_SELECTORS) return reject('oversized-input', `选择器数量超过 ${MAX_SELECTORS}`);
  const rendered: string[] = [];
  const notes: Finding[] = [];
  for (const group of groups) {
    const res = parseComplex(group, source, depth);
    if (res.ok === false) return res;
    rendered.push(res.value);
    if (res.notes) notes.push(...res.notes);
  }
  return { ok: true, value: rendered.map((r) => `${SCOPE} ${r}`).join(', '), notes };
}

function parseComplex(tokens: Token[], source: string, depth: number): SelResult {
  const raw = rawRange(source, tokens);
  const reject = (category: string, detail: string): SelResult => ({
    ok: false,
    findings: [finding(category, detail, raw)],
  });

  if (depth > MAX_NESTING) return reject('malformed-syntax', ':not() 嵌套层数超限');

  let out = '';
  let current: SimpleNode[] = [];
  let combinator: ' ' | '>' | null = null;
  let endedWithCombinator = false;
  const notes: Finding[] = [];

  const flush = (): boolean => {
    if (!current.length) return false;
    const chunk = current.map(renderSimple).join('');
    out += (out ? (combinator ?? ' ') : '') + chunk;
    current = [];
    combinator = null;
    endedWithCombinator = false;
    return true;
  };

  for (let k = 0; k < tokens.length; k++) {
    const tok = tokens[k];
    if (tok.t === 'ws') {
      // Whitespace only separates compounds; between simple selectors inside
      // one compound (`.a.b`) it is merely formatting.
      if (current.length && endsCompound(current) && combinator === null) combinator = ' ';
      continue;
    }
    if (combinator === ' ' && current.length) flush();
    if (tok.t === '[' || tok.t === ']') {
      return reject(
        'attribute-selector',
        '属性选择器 (如 [value^="…"]) 可逐字符反射输入框敏感值, 造成侧信道外泄',
      );
    }
    if (tok.t === '(' || tok.t === ')') return reject('malformed-syntax', '选择器中有游离括号');
    if (tok.t === 'delim' && tok.v === '*') {
      return reject('universal-selector', '通配选择器 * 会波及容器内全部元素');
    }
    if (tok.t === 'delim' && (tok.v === '+' || tok.v === '~')) {
      return reject('sibling-combinator', '兄弟组合器 + / ~ 可能跨越容器边界');
    }
    if (tok.t === 'delim' && tok.v === '>') {
      if (!current.length && !out) return reject('malformed-syntax', '选择器以子组合器开头');
      flush();
      combinator = '>';
      endedWithCombinator = true;
      continue;
    }
    if (tok.t === 'delim' && tok.v === '.') {
      const nameTok = tokens[k + 1];
      if (!nameTok || nameTok.t !== 'ident' || !isSafeName(nameTok.v)) {
        return reject('malformed-syntax', '类选择器缺少合法类名');
      }
      if (nameTok.raw.includes('\\')) {
        notes.push(finding('selector-escape', `类名使用反斜杠编码伪装 (${nameTok.raw})`, raw));
      }
      current.push({ kind: 'class', name: nameTok.v });
      k++;
      continue;
    }
    if (tok.t === 'hash') {
      if (!tok.id || !isSafeName(tok.v)) return reject('malformed-syntax', `非法 id ${tok.v}`);
      current.push({ kind: 'id', name: tok.v });
      continue;
    }
    if (tok.t === 'ident') {
      const name = tok.v.toLowerCase();
      if (tok.raw.includes('\\')) {
        notes.push(finding('selector-escape', `元素名使用反斜杠编码伪装 (${tok.raw})`, raw));
      }
      if (FOREIGN_ELEMENTS.has(name)) {
        return reject('global-scope-selector', `元素 ${name} 属于全站范围, 皮肤只能影响预览容器`);
      }
      if (!ALLOWED_ELEMENTS.has(name)) {
        return reject('global-scope-selector', `元素 ${tok.v} 未在放行元素列表中`);
      }
      current.push({ kind: 'element', name });
      continue;
    }
    if (tok.t === 'colon') {
      const next = tokens[k + 1];
      if (next?.t === 'colon') {
        const nameTok = tokens[k + 2];
        const name = nameTok?.t === 'ident' ? nameTok.v.toLowerCase() : '';
        if (!ALLOWED_PSEUDO_ELEMENTS.has(name)) {
          return reject('malformed-syntax', `伪元素 ::${name || '?'} 未放行`);
        }
        current.push({ kind: 'pseudo-element', name });
        k += 2;
        continue;
      }
      if (next?.t === 'ident') {
        const name = next.v.toLowerCase();
        if (BLOCKED_PSEUDO_CLASSES.has(name) || !ALLOWED_PSEUDO_CLASSES.has(name)) {
          return reject(
            name === 'root' || name === 'host' ? 'global-scope-selector' : 'malformed-syntax',
            `伪类 :${name} 未放行`,
          );
        }
        current.push({ kind: 'pseudo-class', name });
        k++;
        continue;
      }
      if (next?.t === 'function') {
        const name = next.v.toLowerCase();
        if (name !== 'not') {
          return reject(
            name === 'has' ? 'attribute-selector' : 'malformed-syntax',
            `函数伪类 :${name}(…) 未放行`,
          );
        }
        const innerTokens = tokens.slice(k + 2);
        const close = findClosingParen(innerTokens);
        if (close < 0) return reject('malformed-syntax', ':not() 括号未闭合');
        const inner = stripWsTokens(innerTokens.slice(0, close));
        if (inner.some((t) => t.t === '[')) {
          return reject('attribute-selector', ':not() 内禁止属性选择器');
        }
        if (inner.some((t) => t.t === 'comma')) {
          return reject('malformed-syntax', ':not() 内只允许单一复合选择器');
        }
        const innerRes = parseComplex(inner, source, depth + 1);
        if (innerRes.ok === false) return innerRes;
        current.push({ kind: 'not', inner: innerRes.value });
        k = k + 2 + close;
        continue;
      }
      return reject('malformed-syntax', '冒号后缺少合法伪类');
    }
    return reject('malformed-syntax', `选择器包含非法记号 ${tok.raw || tok.t}`);
  }
  if (!flush()) return reject('malformed-syntax', '选择器不完整');
  if (endedWithCombinator && combinator !== null) {
    // trailing combinator leaves `current` empty, caught above, but be explicit
    return reject('malformed-syntax', '选择器以组合器结尾');
  }
  if (!out) return reject('malformed-syntax', '空选择器');
  return { ok: true, value: out, notes: notes.length ? notes : undefined };
}

function renderSimple(node: SimpleNode): string {
  switch (node.kind) {
    case 'class':
      return `.${serializeIdent(node.name ?? '')}`;
    case 'id':
      return `#${serializeIdent(node.name ?? '')}`;
    case 'element':
      return node.name ?? '';
    case 'pseudo-class':
      return `:${node.name}`;
    case 'pseudo-element':
      return `::${node.name}`;
    case 'not':
      return `:not(${node.inner})`;
  }
}

/** True when the next simple selector after whitespace starts a new compound. */
function endsCompound(nodes: SimpleNode[]): boolean {
  void nodes;
  return true;
}

function isSafeName(name: string): boolean {
  return /^[A-Za-z_][A-Za-z0-9_-]{0,47}$/.test(name);
}

function rawRange(source: string, tokens: Token[]): string {
  if (!tokens.length) return '';
  const start = tokens[0].s ?? 0;
  const end = tokens[tokens.length - 1].e ?? start;
  return source.slice(start, end);
}

// ---------------------------------------------------------------------------
// Media query validation

const MEDIA_FEATURES: Record<string, 'length' | 'orientation' | 'scheme' | 'motion'> = {
  'min-width': 'length',
  'max-width': 'length',
  'min-height': 'length',
  'max-height': 'length',
  orientation: 'orientation',
  'prefers-color-scheme': 'scheme',
  'prefers-reduced-motion': 'motion',
};

const MEDIA_UNITS = new Set(['px', 'em', 'rem']);

function parseMediaQuery(tokens: Token[]): string | null {
  if (!tokens.length) return null;
  let k = 0;
  const words: string[] = [];
  const features: string[] = [];
  const identAt = (index: number): string | null => (tokens[index]?.t === 'ident' ? tokens[index].v.toLowerCase() : null);

  const first = identAt(0);
  if (first === 'only') {
    words.push('only');
    k++;
    const second = identAt(k);
    if (second !== 'screen' && second !== 'all') return null;
    words.push(second);
    k++;
  } else if (first === 'screen' || first === 'all') {
    words.push(first);
    k++;
  } else if (first !== null && first !== 'not') {
    // the first token may already be a feature `(…)`; handled below
  }

  while (k < tokens.length) {
    const tok = tokens[k];
    if (tok.t === 'ws') {
      k++;
      continue;
    }
    if (tok.t === 'ident' && tok.v.toLowerCase() === 'and') {
      // `screen and (…)` and `(…) and (…)` are both legal; a leading `and` or
      // two consecutive `and`s are not.
      if (features.length === 0 && words.length === 0) return null;
      if (features.length === 0 && words.length > 0 && tokens[k - 1]?.t === 'ident') return null;
      k++;
      continue;
    }
    if (tok.t !== '(') return null;
    const close = findClosingParen(tokens.slice(k + 1));
    if (close < 0) return null;
    const inner = stripWsTokens(tokens.slice(k + 1, k + 1 + close));
    if (inner.length < 3 || inner[0].t !== 'ident' || inner[1].t !== 'colon') return null;
    const feature = inner[0].v.toLowerCase();
    const kind = MEDIA_FEATURES[feature];
    if (!kind) return null;
    const valueTokens = stripWsTokens(inner.slice(2));
    if (valueTokens.length !== 1) return null;
    const vt = valueTokens[0];
    let rendered: string | null = null;
    if (kind === 'length') {
      if (vt.t === 'dimension') {
        const unit = vt.unit.toLowerCase();
        if (!MEDIA_UNITS.has(unit) || vt.v < 0 || vt.v > 10000) return null;
        rendered = `${fmtMedia(vt.v)}${unit}`;
      } else if (vt.t === 'number' && vt.v === 0) {
        rendered = '0px';
      } else return null;
    } else {
      const allowed =
        kind === 'orientation' ? ['portrait', 'landscape']
          : kind === 'scheme' ? ['light', 'dark']
            : ['reduce', 'no-preference'];
      if (vt.t !== 'ident' || !allowed.includes(vt.v.toLowerCase())) return null;
      rendered = vt.v.toLowerCase();
    }
    features.push(`(${feature}: ${rendered})`);
    k = k + 1 + close + 1;
  }
  if (!features.length) return null;
  return [...words, ...features].join(' and ');
}

function fmtMedia(v: number): string {
  return String(Math.round(v * 1000) / 1000);
}

// ---------------------------------------------------------------------------
// Declaration validation

function detectNegative(prop: string, tokens: Token[]): string | null {
  if (!NEGATIVE_BLOCKED_PROPS.has(prop)) return null;
  for (const tok of tokens) {
    if (tok.t === 'dimension' && tok.v < 0) return `${tok.v}${tok.unit}`;
    if (tok.t === 'percentage' && tok.v < 0) return `${tok.v}%`;
    if (tok.t === 'number' && tok.v < 0) return String(tok.v);
  }
  return null;
}

// ---------------------------------------------------------------------------
// Parser

class Parser {
  private pos = 0;
  private findings: Finding[] = [];
  private rules: SanitizedRule[] = [];
  private accepted: SanitizedDecl[] = [];
  private rulesSeen = 0;
  private declsAccepted = 0;
  private declsRejected = 0;
  private rulesRejected = 0;
  private mediaDepth = 0;

  constructor(
    private source: string,
    private tokens: Token[],
  ) {}

  private peek(offset = 0): Token {
    return this.tokens[Math.min(this.pos + offset, this.tokens.length - 1)];
  }

  private advance(): Token {
    const tok = this.peek();
    if (this.pos < this.tokens.length - 1) this.pos++;
    return tok;
  }

  private raw(tokens: Token[]): string {
    return rawRange(this.source, tokens);
  }

  private report(category: string, detail: string, raw: string): void {
    this.findings.push(finding(category, detail, raw));
  }

  parse(): void {
    this.parseRuleList(null);
  }

  private parseRuleList(media: string | null): void {
    while (true) {
      const tok = this.peek();
      if (tok.t === 'eof') return;
      if (tok.t === 'ws' || tok.t === 'cdo' || tok.t === 'cdc') {
        this.advance();
        continue;
      }
      if (tok.t === '}') {
        this.advance();
        if (media !== null) return; // end of an enclosing @media block
        this.report('malformed-syntax', '游离的右大括号 (畸形容器边界)', '}');
        this.rulesRejected++;
        continue;
      }
      if (tok.t === 'at') {
        this.parseAtRule(media);
        continue;
      }
      if (this.rulesSeen >= MAX_RULES) {
        this.report('oversized-input', `规则数超过 ${MAX_RULES} 条, 余下输入已丢弃`, this.raw([tok]));
        this.pos = this.tokens.length - 1;
        return;
      }
      this.parseStyleRule(media);
    }
  }

  private skipBlock(): boolean {
    // assumes the opening `{` was just consumed; returns true when it closed
    let depth = 1;
    while (true) {
      const tok = this.peek();
      if (tok.t === 'eof') return false;
      this.advance();
      if (tok.t === '{') depth++;
      else if (tok.t === '}') {
        depth--;
        if (depth === 0) return true;
      }
    }
  }

  private parseAtRule(parentMedia: string | null): void {
    const atTok = this.advance();
    if (atTok.t !== 'at') return;
    const name = atTok.v.toLowerCase();
    const prelude: Token[] = [];
    let hasBlock = false;
    while (true) {
      const tok = this.peek();
      if (tok.t === 'eof') break;
      if (tok.t === '{') {
        this.advance();
        hasBlock = true;
        break;
      }
      if (tok.t === 'semicolon') {
        this.advance();
        break;
      }
      if (tok.t === '}') break;
      prelude.push(this.advance());
    }
    const rawText = this.raw([atTok, ...prelude]);
    const disguised = /\/\*|\\[0-9a-fA-F]/.test(rawText);

    // Disguised spellings of any at-rule are rejected outright, whatever they
    // decode to. This covers `@\69mport`, `@IMPORT`, `@im/**/port`.
    if (/\*|\\(?![nrt])/.test(atTok.raw) || atTok.raw.replace(/^@/, '').includes('\\')) {
      this.report('at-rule-obfuscated', `@ 规则名被转义/注释拆词伪装: ${atTok.raw}`, rawText);
      this.rulesRejected++;
      if (hasBlock) this.skipBlock();
      return;
    }

    if (name === 'media' && !disguised) {
      if (parentMedia !== null || this.mediaDepth >= 1) {
        this.report('media-blocked', '不支持嵌套 @media', rawText);
        this.rulesRejected++;
        if (hasBlock) this.skipBlock();
        return;
      }
      const media = this.parseMedia(prelude, rawText);
      if (media === null) {
        if (hasBlock) this.skipBlock();
        return;
      }
      if (!hasBlock) {
        this.report('media-blocked', '@media 缺少样式块', rawText);
        this.rulesRejected++;
        return;
      }
      this.mediaDepth++;
      this.parseRuleList(media);
      this.mediaDepth--;
      return;
    }

    let category = 'at-rule-blocked';
    if (name === 'import') category = 'at-import-blocked';
    if (name === 'font-face') category = 'at-font-face-blocked';
    if (disguised) category = 'at-rule-obfuscated';
    this.report(category, `@${name} 规则未被放行${disguised ? ' (含伪装写法)' : ''}`, rawText);
    this.rulesRejected++;
    if (hasBlock) this.skipBlock();
  }

  private parseMedia(prelude: Token[], rawText: string): string | null {
    const queries = splitTopLevel(prelude, 'comma').map(stripWsTokens);
    if (!queries.length || queries.some((q) => !q.length)) {
      this.report('media-blocked', '@media 条件为空', rawText);
      this.rulesRejected++;
      return null;
    }
    const res: string[] = [];
    for (const q of queries) {
      const parsed = parseMediaQuery(q);
      if (parsed === null) {
        this.report('media-blocked', `媒体查询条件未被放行: ${this.raw(q)}`, this.raw(q));
        this.rulesRejected++;
        return null;
      }
      res.push(parsed);
    }
    return res.join(', ');
  }

  private parseStyleRule(media: string | null): void {
    this.rulesSeen++;
    const prelude: Token[] = [];
    let hasBlock = false;
    while (true) {
      const tok = this.peek();
      if (tok.t === 'eof') break;
      if (tok.t === '{') {
        this.advance();
        hasBlock = true;
        break;
      }
      if (tok.t === '}' || tok.t === 'semicolon') {
        this.report('malformed-syntax', '选择器缺少左大括号, 已跳过该规则', this.raw(prelude));
        this.rulesRejected++;
        return;
      }
      prelude.push(this.advance());
    }
    const rawPrelude = this.raw(prelude);
    if (!hasBlock) {
      this.report('malformed-syntax', '输入结束时选择器仍未闭合', rawPrelude);
      this.rulesRejected++;
      return;
    }
    if (prelude.some((t) => t.t === 'at' || t.t === 'url')) {
      this.report('malformed-syntax', '选择器中混入 @ / url 记号, 整条规则丢弃', rawPrelude);
      this.rulesRejected++;
      this.skipBlock();
      return;
    }

    const body: Token[] = [];
    let depth = 0;
    let closed = false;
    while (true) {
      const tok = this.peek();
      if (tok.t === 'eof') break;
      if (tok.t === '{') {
        depth++;
        this.advance();
        body.push(tok);
        continue;
      }
      if (tok.t === '}') {
        this.advance();
        if (depth === 0) {
          closed = true;
          break;
        }
        depth--;
        body.push(tok);
        continue;
      }
      body.push(this.advance());
    }
    if (!closed) {
      // Fail closed: a block that never closes means the input structure is
      // unusable, and salvaging declarations from it would guess at intent.
      this.report('malformed-syntax', '规则缺少右大括号 (畸形括号), 整条规则丢弃', rawPrelude);
      this.rulesRejected++;
      return;
    }

    const selector = parseSelectorList(prelude, this.source, 0);
    if (selector.ok === false) {
      for (const f of selector.findings) this.findings.push(f);
      this.rulesRejected++;
      return;
    }
    if (selector.notes) this.findings.push(...selector.notes);

    const declarations = this.parseDeclarations(body, selector.value);
    if (declarations.length === 0) {
      this.rulesRejected++;
      return;
    }
    this.rules.push({ media, selector: selector.value, declarations });
  }

  private parseDeclarations(body: Token[], ruleSelector: string): { prop: string; value: string }[] {
    const parts = splitTopLevel(body, 'semicolon');
    const out: { prop: string; value: string }[] = [];
    const seen = new Set<string>();
    for (const part of parts) {
      const decl = stripWsTokens(part);
      if (decl.length === 0) continue;
      const rawDecl = this.raw(decl);
      if (decl.some((t) => t.t === '{' || t.t === '}')) {
        this.declsRejected++;
        this.report('malformed-syntax', '声明中混入大括号 (疑似嵌套/畸形括号)', rawDecl);
        continue;
      }
      if (out.length >= MAX_DECLS) {
        this.declsRejected++;
        this.report('oversized-input', `单条规则声明数超过 ${MAX_DECLS}`, ruleSelector);
        continue;
      }
      const colonIdx = findTopLevelColon(decl);
      if (colonIdx <= 0) {
        this.declsRejected++;
        this.report('malformed-syntax', '声明缺少属性名或冒号 (疑似注释拆词/畸形语法)', rawDecl);
        continue;
      }
      const nameTokens = stripWsTokens(decl.slice(0, colonIdx));
      if (nameTokens.length === 0) {
        this.declsRejected++;
        this.report('malformed-syntax', '声明属性名为空', rawDecl);
        continue;
      }
      if (nameTokens.length > 1) {
        this.declsRejected++;
        this.report('comment-split-keyword', '属性名包含空白/注释拆词, 整条声明丢弃', rawDecl);
        continue;
      }
      const nameTok = nameTokens[0];
      if (nameTok.t !== 'ident') {
        this.declsRejected++;
        this.report('malformed-syntax', '属性名不是合法标识符', rawDecl);
        continue;
      }
      if (/\\/.test(nameTok.raw)) {
        this.declsRejected++;
        this.report(
          'encoded-obfuscation',
          `属性名使用反斜杠编码伪装 (${nameTok.raw})，整条声明丢弃`,
          rawDecl,
        );
        continue;
      }
      const prop = nameTok.v.toLowerCase();
      if (prop.startsWith('--')) {
        this.declsRejected++;
        this.report('custom-property', `自定义属性 ${nameTok.v} 未被放行`, rawDecl);
        continue;
      }
      if (DANGEROUS_PROPERTIES.has(prop)) {
        this.declsRejected++;
        const category = DANGEROUS_PROPERTY_CATEGORY[prop] ?? 'dangerous-property';
        const detail =
          category === 'overlay-positioning'
            ? `\`${prop}\` 可用于全屏覆盖 / 定位劫持, 已拒绝`
            : category === 'external-url'
              ? `\`${prop}\` 可用于字体或背景外联探针, 已拒绝`
              : category === 'global-override'
                ? '`all` 会重置全部样式, 已拒绝'
                : `\`${prop}\` 属于未放行的危险属性`;
        this.report(category, detail, rawDecl);
        continue;
      }
      if (decl.slice(colonIdx + 1).some((t) => t.t === 'delim' && t.v === '!')) {
        this.declsRejected++;
        this.report('important-override', '!important 会覆盖平台级样式, 已拒绝', rawDecl);
        continue;
      }
      const neg = detectNegative(prop, decl.slice(colonIdx + 1));
      if (neg) {
        this.declsRejected++;
        this.report('negative-value', `\`${prop}\` 使用负值 ${neg}, 负值逃逸已拒绝`, rawDecl);
        continue;
      }
      const valueTokens = decl.slice(colonIdx + 1);
      if (parensUnbalanced(valueTokens)) {
        this.declsRejected++;
        this.report('malformed-syntax', '属性值括号不匹配 (畸形括号语法)', rawDecl);
        continue;
      }
      const res = validateDeclaration(prop, valueTokens, rawDecl);
      if (res.ok === false) {
        this.declsRejected++;
        this.report(res.reason, `属性 ${prop} 的值未通过语法白名单`, rawDecl);
        continue;
      }
      if (seen.has(prop)) out.pop();
      seen.add(prop);
      out.push({ prop, value: res.decl.value });
      this.declsAccepted++;
      this.accepted.push({ prop, value: res.decl.value, raw: rawDecl, rule: ruleSelector });
    }
    return out;
  }

  result(): {
    rules: SanitizedRule[];
    findings: Finding[];
    accepted: SanitizedDecl[];
    rulesRejected: number;
    declsAccepted: number;
    declsRejected: number;
  } {
    return {
      rules: this.rules,
      findings: this.findings,
      accepted: this.accepted,
      rulesRejected: this.rulesRejected,
      declsAccepted: this.declsAccepted,
      declsRejected: this.declsRejected,
    };
  }
}

// ---------------------------------------------------------------------------
// Output invariant check

export function verifyOutput(css: string): { ok: true } | { ok: false; reason: string } {
  if (/url\s*\(/i.test(css)) return { ok: false, reason: 'output contains url()' };
  if (/@(import|font-face|namespace|charset|supports|layer|property)\b/i.test(css)) {
    return { ok: false, reason: 'output contains forbidden at-rule' };
  }
  if (/expression\s*\(|javascript:|vbscript:|-moz-binding|behavior\s*:/i.test(css)) {
    return { ok: false, reason: 'output contains code vector' };
  }
  if (/\[[^\]]*[~^$*|]?=/.test(css)) return { ok: false, reason: 'output contains attribute selector' };
  const withoutMedia = css.replace(/@media[^{]*\{/g, '');
  if (withoutMedia.includes('@')) return { ok: false, reason: 'output contains unexpected at-rule' };
  if (/(^|[;{\s])(position|z-index|inset|transform|clip-path|filter|content)\s*:/i.test(css)) {
    return { ok: false, reason: 'output contains positioning/hijack property' };
  }
  if (/(^|[\s,])html\b|:root|(^|[}\s])body\s*[{,]/i.test(css)) {
    return { ok: false, reason: 'output contains global selector' };
  }
  if (/\\/.test(css)) return { ok: false, reason: 'output contains escape sequences' };
  if (/(^|[\s,])[*+~]\s*[{,]/.test(css)) return { ok: false, reason: 'output contains wildcard/sibling' };
  return { ok: true };
}

// ---------------------------------------------------------------------------

export function sanitizeCss(input: string): SanitizeResult {
  const findings: Finding[] = [];
  const inputLength = input.length;
  let source = input;
  if (inputLength > MAX_INPUT) {
    findings.push(finding('oversized-input', `输入 ${inputLength} 字节, 超过上限 ${MAX_INPUT}`, input.slice(0, 160)));
    source = input.slice(0, MAX_INPUT);
  }
  const tok = tokenize(source);
  if (tok.controlChars > 0) {
    findings.push(finding('control-characters', `清理了 ${tok.controlChars} 个控制字符 / 零宽字符`, ''));
  }
  const parser = new Parser(tok.clean, tok.tokens);
  try {
    parser.parse();
  } catch (err) {
    findings.push(finding('malformed-syntax', `解析异常已安全兜底: ${(err as Error).message}`, source.slice(0, 160)));
  }
  const parsed = parser.result();
  findings.unshift(...parsed.findings);
  findings.sort((a, b) => severityRank(b.severity) - severityRank(a.severity));

  const css = serializeRules(parsed.rules);
  const check = verifyOutput(css);
  if (check.ok === false) {
    findings.unshift(finding('malformed-syntax', `输出自检失败, 已清空: ${check.reason}`, css.slice(0, 160)));
    return {
      css: '',
      rules: [],
      findings,
      declarations: [],
      stats: {
        inputLength,
        rulesAccepted: 0,
        rulesRejected: parsed.rulesRejected,
        declarationsAccepted: 0,
        declarationsRejected: parsed.declsRejected,
        findings: findings.length,
      },
      ok: false,
    };
  }
  return {
    css,
    rules: parsed.rules,
    findings,
    declarations: parsed.accepted,
    stats: {
      inputLength,
      rulesAccepted: parsed.rules.length,
      rulesRejected: parsed.rulesRejected,
      declarationsAccepted: parsed.declsAccepted,
      declarationsRejected: parsed.declsRejected,
      findings: findings.length,
    },
    ok: true,
  };
}

function severityRank(s: Severity): number {
  return ({ critical: 4, high: 3, medium: 2, low: 1, info: 0 } as const)[s] ?? 0;
}

function serializeRules(rules: SanitizedRule[]): string {
  const out: string[] = ['/* tenant skin (sanitized) */'];
  for (const rule of rules) {
    const body = rule.declarations.map((d) => `  ${d.prop}: ${d.value};`).join('\n');
    const block = `${rule.selector} {\n${body}\n}`;
    if (rule.media) out.push(`@media ${rule.media} {\n${indent(block)}\n}`);
    else out.push(block);
  }
  return out.join('\n');
}

function indent(text: string): string {
  return text.replace(/^/gm, '  ');
}
