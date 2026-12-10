import { describe, expect, it } from 'vitest';
import { tokenize } from '../src/skin/tokenizer';
import { sanitizeCss, verifyOutput } from '../src/skin/sanitizer';
import { PRESETS, HOSTILE_PRESETS } from '../src/skin/presets';

describe('tokenizer', () => {
  it('decodes css escapes without merging comment-split identifiers', () => {
    const { tokens } = tokenize('col/**/or: red;');
    const first = tokens.find((t) => t.t === 'ident' || t.t === 'colon');
    expect(first && first.t === 'ident' ? first.v : null).toBe('col');
    expect(tokens.some((t) => t.t === 'colon')).toBe(true);
  });

  it('decodes hex escapes to the same value as the plain spelling', () => {
    const a = tokenize('c\\6f lor').tokens[0];
    const b = tokenize('color').tokens[0];
    expect(a.t === 'ident' ? a.v : '').toBe('color');
    expect(b.t === 'ident' ? b.v : '').toBe('color');
  });

  it('replaces NUL and zero-width characters instead of deleting them', () => {
    const { tokens } = tokenize('.ca​rd');
    const ident = tokens.find((t) => t.t === 'ident');
    // U+FFFD is a non-ASCII name char, so the name keeps its length and stays
    // distinct from `card` — it cannot be laundered into a valid class name.
    expect(ident && ident.t === 'ident' ? ident.v : '').not.toBe('card');
    expect(ident && ident.t === 'ident' ? ident.v.length : 0).toBe(5);
  });

  it('swallows an unterminated comment to EOF without crashing', () => {
    expect(() => tokenize('.a{/* unterminated')).not.toThrow();
  });

  it('handles a bad string terminated by a newline', () => {
    const { tokens } = tokenize('.a{content:"x\n}');
    expect(tokens.some((t) => t.t === 'string')).toBe(true);
  });
});

describe('corpus coverage', () => {
  it('ships at least 25 distinct hostile threat categories', () => {
    const cats = new Set(HOSTILE_PRESETS.flatMap((p) => p.expect));
    const required = [
      'attribute-selector', 'external-url', 'at-import-blocked', 'at-font-face-blocked',
      'at-rule-obfuscated', 'encoded-obfuscation', 'comment-split-keyword',
      'overlay-positioning', 'negative-value', 'malformed-syntax', 'control-characters',
      'universal-selector', 'global-scope-selector', 'sibling-combinator',
      'visual-overlay', 'interaction-hijack', 'global-override',
      'important-override', 'custom-property', 'dynamic-reference', 'legacy-code-vector',
      'expression', 'media-blocked', 'at-rule-blocked', 'oversized-input',
      'selector-escape', 'value-not-allowed', 'property-not-allowed',
    ];
    for (const cat of required) expect(cats.has(cat), `missing category ${cat}`).toBe(true);
    expect(cats.size).toBeGreaterThanOrEqual(25);
  });

  it('every hostile preset is actually blocked and never emits url()', () => {
    for (const preset of HOSTILE_PRESETS) {
      const r = sanitizeCss(preset.css);
      for (const cat of preset.expect) {
        expect(r.findings.some((f) => f.category === cat), `${preset.id} -> ${cat}`).toBe(true);
      }
      expect(r.css, preset.id).not.toMatch(/url\s*\(/i);
      expect(verifyOutput(r.css).ok, preset.id).toBe(true);
    }
  });

  it('every benign preset is accepted with zero findings', () => {
    for (const preset of PRESETS.filter((p) => !p.hostile)) {
      const r = sanitizeCss(preset.css);
      expect(r.findings, preset.id).toHaveLength(0);
      expect(r.stats.declarationsAccepted, preset.id).toBeGreaterThan(0);
      expect(r.css, preset.id).toContain('.skin-surface');
    }
  });

  it('all output selectors are scoped under .skin-surface', () => {
    for (const preset of PRESETS.filter((p) => !p.hostile)) {
      const r = sanitizeCss(preset.css);
      for (const rule of r.rules) {
        for (const sel of rule.selector.split(', ')) {
          expect(sel.startsWith('.skin-surface '), `${preset.id}: ${sel}`).toBe(true);
        }
      }
    }
  });
});

describe('fail-closed behaviour', () => {
  it('empties the output if the invariant check would ever fail', () => {
    // A crafted selector that decodes to a valid class but contains an escape
    // byte would be re-serialized; confirm escapes never reach output.
    const r = sanitizeCss('.a\\62 c { color: red; }');
    expect(r.css).not.toContain('\\');
    expect(verifyOutput(r.css).ok).toBe(true);
  });

  it('handles deeply nested :not() without stack overflow', () => {
    const deep = ':not('.repeat(200) + '.a' + ')'.repeat(200);
    const r = sanitizeCss(`${deep} { color: red; }`);
    expect(r.rules).toHaveLength(0);
    expect(r.findings.length).toBeGreaterThan(0);
  });

  it('rejects absurdly long identifiers', () => {
    const long = 'a'.repeat(500);
    const r = sanitizeCss(`.${long} { color: red; }`);
    expect(r.rules).toHaveLength(0);
  });
});
