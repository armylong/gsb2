// Property allowlist and value grammar. A declaration survives only if its
// property is on the list AND its entire value matches the accepted grammar.
// Anything else (url(), image-set(), expression(), var(), env(), attr(),
// element(), custom properties, @-refs, ...) is rejected outright rather than
// merely "filtered", and every accepted value is re-serialized from parsed
// numeric channels into canonical text.

import { hslToRgb, hwbToRgb, parseColorKeyword, parseHex, rgbaToCss } from './colors.ts';
import type { Token } from './tokenizer.ts';

export type PropKind =
  | 'color'
  | 'keywords'
  | 'font-family'
  | 'font-size'
  | 'font-weight'
  | 'font-style'
  | 'font'
  | 'line-height'
  | 'letter-spacing'
  | 'text-align'
  | 'text-transform'
  | 'text-decoration'
  | 'display'
  | 'opacity'
  | 'length'
  | 'length-pct'
  | 'border-width'
  | 'border-radius'
  | 'border-style'
  | 'shadow'
  | 'border-shorthand'
  | 'transition';

interface PropSpec {
  kind: PropKind;
  keywords?: readonly string[];
  /** Ident values that must never be accepted for this property. */
  blocked?: readonly string[];
}

export const PROP_SPECS: Record<string, PropSpec> = {
  color: { kind: 'color' },
  'background-color': { kind: 'color' },
  'background-image': { kind: 'keywords', keywords: ['none'] },
  'background': { kind: 'keywords', keywords: ['none'] },
  'border-color': { kind: 'color' },
  'border-top-color': { kind: 'color' },
  'border-right-color': { kind: 'color' },
  'border-bottom-color': { kind: 'color' },
  'border-left-color': { kind: 'color' },
  'outline-color': { kind: 'color' },
  'text-decoration-color': { kind: 'color' },
  'caret-color': { kind: 'color' },
  'border-radius': { kind: 'border-radius' },
  'border': { kind: 'border-shorthand' },
  'border-top': { kind: 'border-shorthand' },
  'border-right': { kind: 'border-shorthand' },
  'border-bottom': { kind: 'border-shorthand' },
  'border-left': { kind: 'border-shorthand' },
  'outline': { kind: 'border-shorthand' },
  'border-width': { kind: 'border-width' },
  'border-top-width': { kind: 'border-width' },
  'border-right-width': { kind: 'border-width' },
  'border-bottom-width': { kind: 'border-width' },
  'border-left-width': { kind: 'border-width' },
  'outline-width': { kind: 'border-width' },
  'border-style': { kind: 'border-style' },
  'outline-style': { kind: 'border-style' },
  'box-shadow': { kind: 'shadow' },
  'text-shadow': { kind: 'shadow' },
  'font-family': { kind: 'font-family' },
  'font-size': { kind: 'font-size' },
  'font-weight': { kind: 'font-weight' },
  'font-style': { kind: 'font-style' },
  'font': { kind: 'font', blocked: ['src', 'url', 'expression'] },
  'line-height': { kind: 'line-height' },
  'letter-spacing': { kind: 'letter-spacing' },
  'text-align': { kind: 'text-align' },
  'text-transform': { kind: 'text-transform' },
  'text-decoration': { kind: 'text-decoration' },
  'display': { kind: 'display' },
  'padding': { kind: 'length-pct' },
  'padding-top': { kind: 'length' },
  'padding-right': { kind: 'length' },
  'padding-bottom': { kind: 'length' },
  'padding-left': { kind: 'length' },
  'margin': { kind: 'length-pct' },
  'margin-top': { kind: 'length' },
  'margin-right': { kind: 'length' },
  'margin-bottom': { kind: 'length' },
  'margin-left': { kind: 'length' },
  'width': { kind: 'length-pct' },
  'height': { kind: 'length-pct' },
  'min-width': { kind: 'length-pct' },
  'min-height': { kind: 'length-pct' },
  'max-width': { kind: 'length-pct' },
  'max-height': { kind: 'length-pct' },
  'gap': { kind: 'length-pct' },
  'row-gap': { kind: 'length-pct' },
  'column-gap': { kind: 'length-pct' },
  'opacity': { kind: 'opacity' },
  'transition': { kind: 'transition' },
  'visibility': { kind: 'keywords', keywords: ['visible', 'hidden'] },
  'white-space': { kind: 'keywords', keywords: ['normal', 'nowrap', 'pre-wrap', 'pre-line', 'break-spaces'] },
  'word-break': { kind: 'keywords', keywords: ['normal', 'break-all', 'keep-all', 'break-word'] },
  'overflow-wrap': { kind: 'keywords', keywords: ['normal', 'break-word', 'anywhere'] },
  'text-overflow': { kind: 'keywords', keywords: ['clip', 'ellipsis'] },
};

/** Properties that could move or hide content outside / over the container. */
export const DANGEROUS_PROPERTIES = new Set([
  'position', 'top', 'right', 'bottom', 'left', 'inset', 'inset-block', 'inset-inline',
  'float', 'clear', 'z-index', 'transform', 'translate', 'rotate', 'scale', 'perspective',
  'perspective-origin', 'transform-origin', 'transform-style', 'backface-visibility',
  'clip', 'clip-path', 'mask', 'mask-image', 'mask-border', 'filter', 'backdrop-filter',
  'mix-blend-mode', 'isolation', 'content', 'quotes', 'cursor', 'pointer-events', 'all',
  'contain', 'will-change', 'view-transition-name', 'anchor-name', 'position-anchor',
  'list-style', 'list-style-image', 'list-style-type', 'behavior', '-moz-binding',
  'overflow', 'overflow-x', 'overflow-y', 'resize', 'appearance', 'background-attachment',
  'background-blend-mode', 'shape-outside', 'offset-path', 'offset-anchor', 'offset-distance',
  'zoom', 'object-fit', 'object-position', 'font-feature-settings', 'font-variation-settings',
  'src', 'unicode-range', 'size', 'page', 'break-before', 'break-after', 'break-inside',
  'columns', 'column-count', 'hyphens', 'user-select', 'touch-action', 'scroll-behavior',
]);

export interface Decl {
  prop: string;
  value: string;
  /** The original text of the declaration body (for audit display). */
  raw: string;
}

export type DeclResult = { ok: true; decl: Decl } | { ok: false; reason: string; property?: string };

/** Classify a token that made a value unacceptable, for the audit trail. */
export function categorizeReject(tok: Token): string | null {
  if (tok.t === 'at') return 'at-rule';
  if (tok.t === 'url') return 'external-url';
  if (tok.t === 'function') {
    const f = tok.v.toLowerCase();
    if (f === 'url' || f === 'src') return 'external-url';
    if (['image', 'image-set', 'paint', 'cross-fade'].includes(f)) return 'external-url';
    if (['var', 'env', 'attr', 'element'].includes(f)) return 'dynamic-reference';
    if (f === 'expression') return 'expression';
    return 'disallowed-function';
  }
  if (tok.t === 'ident') {
    const low = tok.v.toLowerCase();
    if (low === 'expression' || low.includes('expression') || low === 'javascript' || low === 'vbscript') {
      return 'legacy-code-vector';
    }
    if (/^expression$|^behaviou?r$|^-moz-binding$|^-moz-/.test(low)) return 'legacy-code-vector';
  }
  if (tok.t === 'string' && /url\s*\(/i.test(tok.v)) return 'external-url';
  return null;
}

export function validateDeclaration(prop: string, valueTokens: Token[], raw: string): DeclResult {
  const spec = PROP_SPECS[prop];
  if (!spec) {
    return {
      ok: false,
      property: prop,
      reason: DANGEROUS_PROPERTIES.has(prop) ? 'dangerous-property' : 'property-not-allowed',
    };
  }
  const value = serializeValue(spec, valueTokens);
  if (value === null || value === '') {
    const cat = valueTokens.map(categorizeReject).find((c) => c !== null);
    return { ok: false, property: prop, reason: cat ?? 'value-not-allowed' };
  }
  return { ok: true, decl: { prop, value, raw } };
}

// ---------------------------------------------------------------------------
// Token helpers

function stripWs(tokens: Token[]): Token[] {
  let a = 0;
  let b = tokens.length;
  while (a < b && tokens[a].t === 'ws') a++;
  while (b > a && (tokens[b - 1].t === 'ws' || tokens[b - 1].t === 'eof')) b--;
  return tokens.slice(a, b);
}

function splitTopLevelCommas(tokens: Token[]): Token[][] {
  const parts: Token[][] = [];
  let cur: Token[] = [];
  let depth = 0;
  for (const tok of tokens) {
    if (tok.t === '(' || tok.t === 'function' || tok.t === '[') depth++;
    else if (tok.t === ')' || tok.t === ']') depth = Math.max(0, depth - 1);
    if (tok.t === 'comma' && depth === 0) {
      parts.push(cur);
      cur = [];
    } else cur.push(tok);
  }
  parts.push(cur);
  return parts.map(stripWs);
}

function hasTopLevelComma(tokens: Token[]): boolean {
  let depth = 0;
  for (const tok of tokens) {
    if (tok.t === '(' || tok.t === 'function' || tok.t === '[') depth++;
    else if (tok.t === ')' || tok.t === ']') depth--;
    else if (tok.t === 'comma' && depth === 0) return true;
  }
  return false;
}

/** All top-level idents. */
function topIdents(tokens: Token[]): string[] {
  const out: string[] = [];
  let depth = 0;
  for (const tok of tokens) {
    if (tok.t === '(' || tok.t === 'function' || tok.t === '[') depth++;
    else if (tok.t === ')' || tok.t === ']') depth--;
    else if (depth === 0 && tok.t === 'ident') out.push(tok.v.toLowerCase());
  }
  return out;
}

/** Find the token index just after the function call starting at `start`. */
function functionEnd(tokens: Token[], start: number): number | null {
  const first = tokens[start];
  if (!first || (first.t !== 'function' && first.t !== '(')) return null;
  let depth = 1;
  let k = start + 1;
  while (k < tokens.length) {
    const t = tokens[k];
    if (t.t === '(' || t.t === 'function') depth++;
    else if (t.t === ')') {
      depth--;
      if (depth === 0) return k + 1;
    }
    k++;
  }
  return null;
}

const INLINE_COLOR_FNS = ['rgb', 'rgba', 'hsl', 'hsla', 'hwb'];

function serializeValue(spec: PropSpec, tokens: Token[]): string | null {
  const t = stripWs(tokens);
  if (t.length === 0) return null;

  // Global blocklist independent of property kind.
  for (const tok of t) {
    if (tok.t === 'url' || tok.t === 'at' || tok.t === 'cdo' || tok.t === 'cdc') return null;
    if (tok.t === 'function' && !INLINE_COLOR_FNS.includes(tok.v.toLowerCase()) && !allowedFunctionFor(spec, tok.v)) {
      return null;
    }
    if (tok.t === 'ident' && spec.blocked?.includes(tok.v.toLowerCase())) return null;
    if (tok.t === 'delim' && tok.v === '!') return null; // no !important
  }
  // Parenthesis structure: a `function` token carries its own `(`, so any bare
  // `(` is unmatched, and every `)` must close a `function`. Unbalanced /
  // dangling parens are injection noise and are refused outright.
  let parenDepth = 0;
  for (const tok of t) {
    if (tok.t === '(') return null;
    if (tok.t === 'function') parenDepth++;
    else if (tok.t === ')') {
      parenDepth--;
      if (parenDepth < 0) return null;
    }
  }
  if (parenDepth !== 0) return null;
  if (t.some((tok) => tok.t === 'string') && spec.kind !== 'font-family' && spec.kind !== 'font') return null;

  switch (spec.kind) {
    case 'color':
      return serializeColor(t);
    case 'keywords': {
      const idents = topIdents(t);
      if (!idents.length) return null;
      return idents.every((k) => spec.keywords?.includes(k)) ? idents.join(' ') : null;
    }
    case 'font-family':
      return serializeFontFamily(t);
    case 'font-size':
      return t.length === 1 ? serializeFontSize(t[0]) : null;
    case 'font-weight':
      return t.length === 1 ? serializeFontWeight(t[0]) : null;
    case 'font-style':
      return oneIdent(t, ['normal', 'italic', 'oblique']);
    case 'line-height':
      return t.length === 1 ? serializeLineHeight(t[0]) : null;
    case 'letter-spacing':
      return t.length === 1 ? serializeLetterSpacing(t[0]) : null;
    case 'text-align':
      return oneIdent(t, ['left', 'right', 'center', 'justify', 'start', 'end']);
    case 'text-transform':
      return oneIdent(t, ['none', 'capitalize', 'uppercase', 'lowercase', 'full-width']);
    case 'text-decoration':
      return serializeTextDecoration(t);
    case 'display':
      return oneIdent(t, [
        'none', 'block', 'inline', 'inline-block', 'flex', 'inline-flex', 'grid',
        'inline-grid', 'flow-root', 'contents',
      ]);
    case 'opacity':
      return t.length === 1 ? serializeOpacity(t[0]) : null;
    case 'length':
      return serializeLengths(t, { allowPct: false, allowNeg: true });
    case 'length-pct':
      return serializeLengths(t, { allowPct: true, allowNeg: true });
    case 'border-width':
      return serializeLengths(t, { allowPct: false, allowNeg: false });
    case 'border-radius':
      return serializeBorderRadius(t);
    case 'border-style':
      return serializeBorderStyle(t);
    case 'shadow':
      return serializeShadow(t);
    case 'border-shorthand':
      return serializeBorderShorthand(t);
    case 'transition':
      return serializeTransition(t);
    case 'font':
      return serializeFontShorthand(t);
  }
}

function allowedFunctionFor(spec: PropSpec, name: string): boolean {
  void spec;
  void name;
  return false;
}

function oneIdent(tokens: Token[], allowed: readonly string[]): string | null {
  if (tokens.length !== 1 || tokens[0].t !== 'ident') return null;
  const v = tokens[0].v.toLowerCase();
  return allowed.includes(v) ? v : null;
}

// ---------------------------------------------------------------------------
// Lengths

const ABS_UNITS: Record<string, number> = {
  px: 1,
  pt: 4 / 3,
  pc: 16,
  in: 96,
  cm: 96 / 2.54,
  mm: 96 / 25.4,
  q: 96 / 101.6,
};
const REL_UNITS = new Set(['em', 'rem', '%', 'vh', 'vw', 'vmin', 'vmax', 'ex', 'ch', 'lh', 'rlh', 'svh', 'dvh', 'cqw', 'cqh']);

function fmt(v: number): string {
  const r = Math.round(v * 1000) / 1000;
  return Object.is(r, -0) ? '0' : String(r);
}

export function serializeLengthToken(tok: Token, allowPct: boolean, allowRel = true): { css: string; pct: boolean; negative: boolean } | null {
  if (tok.t === 'number') return tok.v === 0 ? { css: '0px', pct: false, negative: false } : null;
  if (tok.t === 'percentage') {
    if (!allowPct) return null;
    return { css: `${fmt(tok.v)}%`, pct: true, negative: tok.v < 0 };
  }
  if (tok.t === 'dimension') {
    const unit = tok.unit.toLowerCase();
    if (unit in ABS_UNITS) return { css: `${fmt(tok.v)}${unit}`, pct: false, negative: tok.v < 0 };
    if (allowRel && REL_UNITS.has(unit)) return { css: `${fmt(tok.v)}${unit}`, pct: false, negative: tok.v < 0 };
    return null;
  }
  return null;
}

function serializeLengths(tokens: Token[], opts: { allowPct: boolean; allowNeg: boolean }): string | null {
  const parts = tokens.filter((t) => t.t !== 'ws');
  if (parts.length < 1 || parts.length > 4) return null;
  if (hasTopLevelComma(tokens)) return null;
  const out: string[] = [];
  for (const tok of parts) {
    const p = serializeLengthToken(tok, opts.allowPct);
    if (!p) return null;
    if (p.negative && !opts.allowNeg) return null;
    out.push(p.css);
  }
  return out.join(' ');
}

function serializeFontSize(tok: Token): string | null {
  if (tok.t === 'ident') {
    const v = tok.v.toLowerCase();
    if (['xx-small', 'x-small', 'small', 'medium', 'large', 'x-large', 'xx-large', 'xxx-large', 'smaller', 'larger'].includes(v)) return v;
    return null;
  }
  const p = serializeLengthToken(tok, true);
  if (!p || p.negative) return null;
  return p.css;
}

function serializeFontWeight(tok: Token): string | null {
  if (tok.t === 'number') {
    if (!Number.isInteger(tok.v) || tok.v < 1 || tok.v > 1000) return null;
    return String(tok.v);
  }
  if (tok.t === 'ident') {
    const v = tok.v.toLowerCase();
    if (['normal', 'bold', 'bolder', 'lighter'].includes(v)) return v;
  }
  return null;
}

function serializeLineHeight(tok: Token): string | null {
  if (tok.t === 'ident' && tok.v.toLowerCase() === 'normal') return 'normal';
  if (tok.t === 'number') return tok.v >= 0 ? fmt(tok.v) : null;
  const p = serializeLengthToken(tok, true);
  if (!p || p.negative) return null;
  return p.css;
}

function serializeLetterSpacing(tok: Token): string | null {
  if (tok.t === 'ident' && tok.v.toLowerCase() === 'normal') return 'normal';
  const p = serializeLengthToken(tok, true);
  return p ? p.css : null;
}

function serializeOpacity(tok: Token): string | null {
  const v = tok.t === 'percentage' ? tok.v / 100 : tok.t === 'number' ? tok.v : null;
  if (v === null || !(v >= 0 && v <= 1)) return null;
  return tok.t === 'percentage' ? `${fmt(tok.v)}%` : fmt(v);
}

const BORDER_STYLES = ['none', 'solid', 'dashed', 'dotted', 'double', 'groove', 'ridge', 'inset', 'outset', 'hidden'];

function serializeBorderStyle(tokens: Token[]): string | null {
  if (tokens.length < 1 || tokens.length > 4) return null;
  const out: string[] = [];
  for (const tok of tokens) {
    if (tok.t !== 'ident' || !BORDER_STYLES.includes(tok.v.toLowerCase())) return null;
    out.push(tok.v.toLowerCase());
  }
  return out.join(' ');
}

function serializeBorderRadius(tokens: Token[]): string | null {
  const slash = tokens.findIndex((t) => t.t === 'delim' && t.v === '/');
  if (slash >= 0 && tokens.lastIndexOf(tokens[slash]) !== slash) return null;
  const groups = slash >= 0 ? [stripWs(tokens.slice(0, slash)), stripWs(tokens.slice(slash + 1))] : [tokens];
  const rendered: string[] = [];
  for (const group of groups) {
    const vals: string[] = [];
    for (const tok of group) {
      if (tok.t === 'ws') continue;
      const p = serializeLengthToken(tok, true);
      if (!p || p.negative) return null;
      vals.push(p.css);
    }
    if (vals.length < 1 || vals.length > 4) return null;
    rendered.push(vals.join(' '));
  }
  return rendered.join(' / ');
}

// ---------------------------------------------------------------------------
// Shadows

function serializeShadow(tokens: Token[]): string | null {
  if (tokens.length === 1 && tokens[0].t === 'ident' && tokens[0].v.toLowerCase() === 'none') return 'none';
  const rawGroups = splitTopLevelCommas(tokens);
  const rendered: string[] = [];
  for (const group of rawGroups) {
    let inset = false;
    let lens: string[] = [];
    let color: string | null = null;
    let k = 0;
    while (k < group.length) {
      const tok = group[k];
      if (tok.t === 'ws') {
        k++;
        continue;
      }
      if (tok.t === 'ident' && tok.v.toLowerCase() === 'inset') {
        if (inset) return null;
        inset = true;
        k++;
        continue;
      }
      const len = serializeLengthToken(tok, false, false);
      if (len) {
        if (len.pct) return null;
        lens.push(len.css);
        k++;
        continue;
      }
      let end = k + 1;
      if (tok.t === 'function') {
        const e = functionEnd(group, k);
        if (e === null) return null;
        end = e;
      }
      if (color !== null) return null;
      if (tok.t === 'function' || tok.t === 'ident' || tok.t === 'hash') {
        const c = serializeColor(stripWs(group.slice(k, end)));
        if (c === null) return null;
        color = c;
        k = end;
        continue;
      }
      return null;
    }
    if (lens.length < 2 || lens.length > 4) return null;
    const body = [...lens, color ?? 'currentColor'].join(' ');
    rendered.push(inset ? `inset ${body}` : body);
  }
  return rendered.join(', ');
}

// ---------------------------------------------------------------------------
// Border / outline shorthand

function serializeBorderShorthand(tokens: Token[]): string | null {
  let width: string | null = null;
  let style: string | null = null;
  let color: string | null = null;
  let k = 0;
  while (k < tokens.length) {
    const tok = tokens[k];
    if (tok.t === 'ws') {
      k++;
      continue;
    }
    if (tok.t === 'ident') {
      const v = tok.v.toLowerCase();
      if (BORDER_STYLES.includes(v)) {
        if (style !== null) return null;
        style = v;
        k++;
        continue;
      }
      if (['thin', 'medium', 'thick'].includes(v)) {
        if (width !== null) return null;
        width = v;
        k++;
        continue;
      }
      const c = serializeColor([tok]);
      if (c !== null && color === null) {
        color = c;
        k++;
        continue;
      }
      return null;
    }
    if (tok.t === 'dimension' || tok.t === 'number') {
      if (width !== null) return null;
      const p = serializeLengthToken(tok, false, false);
      if (!p || p.negative) return null;
      width = p.css;
      k++;
      continue;
    }
    let end = k + 1;
    if (tok.t === 'function') {
      const e = functionEnd(tokens, k);
      if (e === null) return null;
      end = e;
    }
    if (tok.t === 'function' || tok.t === 'hash') {
      if (color !== null) return null;
      const c = serializeColor(stripWs(tokens.slice(k, end)));
      if (c === null) return null;
      color = c;
      k = end;
      continue;
    }
    return null;
  }
  if (width === null && style === null && color === null) return null;
  const out: string[] = [];
  if (width) out.push(width);
  if (style) out.push(style);
  if (color) out.push(color);
  return out.join(' ');
}

// ---------------------------------------------------------------------------
// Transition

const TIMING_FNS = ['linear', 'ease', 'ease-in', 'ease-out', 'ease-in-out', 'step-start', 'step-end'];

function serializeTransition(tokens: Token[]): string | null {
  if (tokens.length === 1 && tokens[0].t === 'ident' && tokens[0].v.toLowerCase() === 'none') return 'none';
  const groups = splitTopLevelCommas(tokens);
  const rendered: string[] = [];
  for (const group of groups) {
    let prop: string | null = null;
    let dur: string | null = null;
    let timing: string | null = null;
    let delay: string | null = null;
    let k = 0;
    while (k < group.length) {
      const tok = group[k];
      if (tok.t === 'ws') {
        k++;
        continue;
      }
      if (tok.t === 'ident') {
        const v = tok.v.toLowerCase();
        if (prop === null && v in PROP_SPECS) {
          prop = v;
          k++;
          continue;
        }
        if (TIMING_FNS.includes(v) && timing === null) {
          timing = v;
          k++;
          continue;
        }
        return null;
      }
      if (tok.t === 'dimension') {
        const unit = tok.unit.toLowerCase();
        if (unit !== 'ms' && unit !== 's') return null;
        const ms = unit === 's' ? tok.v * 1000 : tok.v;
        if (ms < 0 || ms > 6000) return null;
        const val = `${fmt(ms)}ms`;
        if (dur === null) dur = val;
        else if (delay === null) delay = val;
        else return null;
        k++;
        continue;
      }
      if (tok.t === 'function') {
        const e = functionEnd(group, k);
        if (e === null) return null;
        const fname = tok.v.toLowerCase();
        if (!['cubic-bezier', 'steps', 'linear'].includes(fname) || timing !== null) return null;
        const args = stripWs(group.slice(k + 1, e - 1));
        if (args.some((t) => t.t !== 'number' && t.t !== 'comma' && t.t !== 'ws')) return null;
        timing = `${fname}(${args.map((t) => (t.t === 'number' ? fmt(t.v) : ',')).join('').replace(/,+/g, ',')})`;
        k = e;
        continue;
      }
      return null;
    }
    if (prop === null || dur === null) return null;
    rendered.push(`${prop} ${dur}${timing ? ` ${timing}` : ''}${delay ? ` ${delay}` : ''}`);
  }
  return rendered.join(', ');
}

// ---------------------------------------------------------------------------
// Font shorthand

function serializeFontShorthand(tokens: Token[]): string | null {
  let style: string | null = null;
  let weight: string | null = null;
  let size: string | null = null;
  let lineHeight: string | null = null;
  let family: Token[] | null = null;
  let k = 0;
  while (k < tokens.length) {
    const tok = tokens[k];
    if (tok.t === 'ident') {
      const v = tok.v.toLowerCase();
      if (!style && ['normal', 'italic', 'oblique'].includes(v)) {
        style = v;
        k++;
        continue;
      }
      if (!weight && ['bold', 'bolder', 'lighter'].includes(v)) {
        weight = v;
        k++;
        continue;
      }
      if (!size && ['xx-small', 'x-small', 'small', 'medium', 'large', 'x-large', 'xx-large', 'xxx-large', 'smaller', 'larger'].includes(v)) {
        size = v;
        k++;
        break;
      }
      family = tokens.slice(k);
      break;
    }
    if (!size && (tok.t === 'dimension' || tok.t === 'percentage' || tok.t === 'number')) {
      const s = serializeFontSize(tok);
      if (!s) return null;
      size = s;
      k++;
      if (tok.t === 'number') break;
      if (tokens[k]?.t === 'ws') k++;
      if (tokens[k]?.t === 'delim' && (tokens[k] as { v: string }).v === '/') {
        k++;
        if (tokens[k]?.t === 'ws') k++;
        const lt = tokens[k];
        if (!lt) return null;
        const lh = serializeLineHeight(lt);
        if (!lh) return null;
        lineHeight = lh;
        k++;
      }
      break;
    }
    return null;
  }
  if (!size || !tokens.slice(k).length) return null;
  const famTokens = stripWs(family ?? tokens.slice(k));
  const fam = serializeFontFamily(famTokens);
  if (!fam) return null;
  const out = [`${style ?? ''}${style ? ' ' : ''}${weight ?? ''}${weight ? ' ' : ''}${size}`.trim()];
  if (lineHeight) out.push(`/ ${lineHeight}`);
  out.push(fam);
  return out.join(' ');
}

// ---------------------------------------------------------------------------
// Font family

const GENERIC_FAMILIES = [
  'serif', 'sans-serif', 'monospace', 'cursive', 'fantasy', 'system-ui',
  'ui-serif', 'ui-sans-serif', 'ui-monospace', 'ui-rounded', 'math', 'emoji', 'fangsong',
];

export function serializeFontFamily(tokens: Token[]): string | null {
  const groups = splitTopLevelCommas(tokens);
  if (!groups.length || groups.some((g) => g.length === 0)) return null;
  const out: string[] = [];
  for (const group of groups) {
    const names: string[] = [];
    let quoted = false;
    for (const tok of group) {
      if (tok.t === 'ws') continue;
      if (tok.t === 'ident') {
        if (quoted) return null;
        names.push(tok.v);
      } else if (tok.t === 'string') {
        if (names.length) return null;
        names.push(tok.v);
        quoted = true;
      } else return null;
    }
    if (!names.length) return null;
    const joined = names.join(' ');
    // Names are restricted to plain word characters, and never a global keyword.
    if (!/^[A-Za-z0-9][A-Za-z0-9 _-]*$/.test(joined)) return null;
    if (/^(inherit|initial|unset|revert|revert-layer)$/i.test(joined) && !quoted) return null;
    if (!quoted && GENERIC_FAMILIES.includes(joined.toLowerCase())) {
      out.push(joined.toLowerCase());
    } else {
      out.push(`"${joined.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`);
    }
  }
  return out.join(', ');
}

// ---------------------------------------------------------------------------
// Text decoration

function serializeTextDecoration(tokens: Token[]): string | null {
  const lines = ['none', 'underline', 'overline', 'line-through', 'blink'];
  const styles = ['solid', 'double', 'dotted', 'dashed', 'wavy'];
  let line: string | null = null;
  let style: string | null = null;
  let color: string | null = null;
  let k = 0;
  while (k < tokens.length) {
    const tok = tokens[k];
    if (tok.t === 'ws') {
      k++;
      continue;
    }
    if (tok.t === 'ident' && lines.includes(tok.v.toLowerCase()) && line === null) {
      line = tok.v.toLowerCase();
      k++;
      continue;
    }
    if (tok.t === 'ident' && styles.includes(tok.v.toLowerCase()) && style === null) {
      style = tok.v.toLowerCase();
      k++;
      continue;
    }
    let end = k + 1;
    if (tok.t === 'function') {
      const e = functionEnd(tokens, k);
      if (e === null) return null;
      end = e;
    }
    if (tok.t === 'function' || tok.t === 'ident' || tok.t === 'hash') {
      if (color !== null) return null;
      const c = serializeColor(stripWs(tokens.slice(k, end)));
      if (c === null) return null;
      color = c;
      k = end;
      continue;
    }
    return null;
  }
  if (!line) return null;
  return [line, style ?? 'solid', color ?? 'currentColor'].join(' ');
}

// ---------------------------------------------------------------------------
// Colour serialization

export function serializeColor(tokens: Token[]): string | null {
  const t = stripWs(tokens);
  if (t.length === 0) return null;
  if (!hasTopLevelComma(t) && t.length === 1) {
    const tok = t[0];
    if (tok.t === 'hash') {
      const c = parseHex(`#${tok.v}`);
      return c ? rgbaToCss(c) : null;
    }
    if (tok.t === 'ident') {
      const k = parseColorKeyword(tok.v);
      if (k === 'special') return 'currentColor';
      return k ? rgbaToCss(k) : null;
    }
  }
  if (t[0].t === 'function' && t[t.length - 1].t === ')') {
    const fn = t[0].v.toLowerCase();
    if (!INLINE_COLOR_FNS.includes(fn)) return null;
    const inner = t.slice(1, t.length - 1);
    for (const tok of inner) {
      if (tok.t === 'function' || tok.t === 'string' || tok.t === 'url' || tok.t === 'at' || tok.t === 'delim') {
        if (tok.t === 'delim' && tok.v !== '/') return null;
        if (tok.t === 'delim' && tok.v === '/' && inner.filter((x) => x.t === 'delim' && x.v === '/').length > 1) return null;
        if (tok.t !== 'delim') return null;
      }
      if (tok.t === '(' || tok.t === ')') return null;
    }
    const pieces = splitSlash(inner);
    if (!pieces) return null;
    const [body, alphaTokens] = pieces;
    let alpha = 1;
    if (alphaTokens) {
      const a = parseAlpha(stripWs(alphaTokens));
      if (a === null) return null;
      alpha = a;
    }
    // Modern syntax separates channels with whitespace; legacy syntax uses
    // commas. Mixing the two is invalid CSS and is rejected.
    let args = splitTopLevelCommas(body);
    if (args.length === 1) args = splitWhitespace(stripWs(body));
    let chans = args;
    if (args.length === 4) {
      const a = parseAlpha(stripWs(args[3]));
      if (a === null) return null;
      alpha = a;
      chans = args.slice(0, 3);
    }
    if (chans.length !== 3) return null;
    if (fn.startsWith('rgb')) {
      const v = chans.map((c) => parseRgbChannel(stripWs(c)));
      if (v.some((x) => x === null)) return null;
      const [r, g, b] = v as number[];
      return rgbaToCss({ r, g, b, a: alpha });
    }
    const hue = parseHue(stripWs(chans[0]));
    const c1 = parsePercentOrNumber(stripWs(chans[1]));
    const c2 = parsePercentOrNumber(stripWs(chans[2]));
    if (hue === null || c1 === null || c2 === null) return null;
    if (fn.startsWith('hsl')) return rgbaToCss(hslToRgb(hue, c1, c2, alpha));
    return rgbaToCss(hwbToRgb(hue, c1, c2, alpha));
  }
  return null;
}

/** Split a token list on top-level whitespace runs. */
function splitWhitespace(tokens: Token[]): Token[][] {
  const parts: Token[][] = [];
  let cur: Token[] = [];
  let depth = 0;
  let sawTok = false;
  for (const tok of tokens) {
    if (tok.t === '(' || tok.t === 'function') depth++;
    else if (tok.t === ')') depth--;
    if (tok.t === 'ws' && depth === 0) {
      if (cur.length) {
        parts.push(cur);
        cur = [];
      }
      continue;
    }
    cur.push(tok);
    sawTok = true;
  }
  if (cur.length) parts.push(cur);
  return sawTok ? parts : [];
}

/** Split inner function tokens on a single top-level `/`; returns null if more than one. */
function splitSlash(tokens: Token[]): [Token[], Token[] | null] | null {
  let idx = -1;
  let depth = 0;
  for (let k = 0; k < tokens.length; k++) {
    const tok = tokens[k];
    if (tok.t === '(' || tok.t === 'function') depth++;
    else if (tok.t === ')') depth--;
    else if (depth === 0 && tok.t === 'delim' && tok.v === '/') {
      if (idx >= 0) return null;
      idx = k;
    }
  }
  if (idx < 0) return [tokens, null];
  return [tokens.slice(0, idx), tokens.slice(idx + 1)];
}

function parseAlpha(tokens: Token[]): number | null {
  if (tokens.length !== 1) return null;
  const tok = tokens[0];
  if (tok.t === 'number') return tok.v >= 0 && tok.v <= 1 ? tok.v : null;
  if (tok.t === 'percentage') return tok.v >= 0 && tok.v <= 100 ? tok.v / 100 : null;
  if (tok.t === 'ident' && tok.v.toLowerCase() === 'none') return 0;
  return null;
}

function parseRgbChannel(tokens: Token[]): number | null {
  if (tokens.length !== 1) return null;
  const tok = tokens[0];
  if (tok.t === 'number') return tok.v >= 0 && tok.v <= 255 ? tok.v : null;
  if (tok.t === 'percentage') return tok.v >= 0 && tok.v <= 100 ? (tok.v / 100) * 255 : null;
  if (tok.t === 'ident' && tok.v.toLowerCase() === 'none') return 0;
  return null;
}

function parsePercentOrNumber(tokens: Token[]): number | null {
  if (tokens.length !== 1) return null;
  const tok = tokens[0];
  if (tok.t === 'percentage') return tok.v >= 0 && tok.v <= 100 ? tok.v : null;
  if (tok.t === 'number') return Math.min(100, Math.max(0, tok.v));
  if (tok.t === 'ident' && tok.v.toLowerCase() === 'none') return 0;
  return null;
}

function parseHue(tokens: Token[]): number | null {
  if (tokens.length !== 1) return null;
  const tok = tokens[0];
  if (tok.t === 'number') return tok.v;
  if (tok.t === 'dimension') {
    const u = tok.unit.toLowerCase();
    if (u === 'deg') return tok.v;
    if (u === 'grad') return (tok.v * 360) / 400;
    if (u === 'rad') return (tok.v * 180) / Math.PI;
    if (u === 'turn') return tok.v * 360;
  }
  return null;
}
