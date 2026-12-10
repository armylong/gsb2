import { test, expect } from '@playwright/test';
import { loadHostileFixtures, loadDemoSamples } from './fixtures';
import { sanitizeSvg } from '../src/sanitizer/sanitize';
import { CATEGORY_META } from '../src/sanitizer/types';

/**
 * Unit-level acceptance: the sanitizer is pure TypeScript, so these run in
 * Node through Playwright's transform pipeline.
 */

const hostile = loadHostileFixtures();
const demo = loadDemoSamples();

const RESIDUE_RULES: Array<{ label: string; re: RegExp }> = [
  { label: 'script 元素', re: /<script/i },
  { label: '事件属性', re: /<\s*[a-z][^>]*\son[a-z]+\s*=/i },
  { label: 'javascript 协议', re: /javascript\s*:/i },
  { label: 'vbscript 协议', re: /vbscript\s*:/i },
  { label: '远程 URL', re: /(?:href|src)\s*=\s*"(?:https?:|\/\/)/i },
  { label: 'CSS url 远程', re: /url\s*\(\s*['"]?(?:https?:|\/\/|\.\.?\/|\/)/i },
  { label: '@import', re: /@import/i },
  { label: '@font-face', re: /@font-face/i },
  { label: 'expression()', re: /expression\s*\(/i },
  { label: 'position:fixed', re: /position\s*:\s*fixed/i },
  { label: 'SMIL 动画', re: /<animate/i }, { label: 'SMIL set', re: /<set\s/i }, { label: 'mpath', re: /<mpath/i },
  { label: 'foreignObject', re: /<foreignObject/i },
  { label: '非图片 data URI', re: /data\s*:\s*(?:text\/html|image\/svg|application\/)/i },
  { label: 'CDATA', re: /<!\[CDATA\[/i },
  { label: 'DOCTYPE', re: /<!DOCTYPE/i },
  { label: '外部实体', re: /<!ENTITY/i },
  { label: '处理指令', re: /<[?]/ },
];

function assertNoResidue(svg: string, name: string): void {
  const hits = RESIDUE_RULES.filter((rule) => rule.re.test(svg)).map((rule) => rule.label);
  expect(hits, `${name}: 残留 ${hits.join(', ')}\n${svg.slice(0, 400)}`).toEqual([]);
}

for (const fixture of hostile) {
  test(`hostile/${fixture.name} 被净化且无危险残留`, () => {
    const result = sanitizeSvg(fixture.source, { uid: `f${fixture.name.replace(/[^a-z0-9]/gi, '')}` });
    expect(result.risks.length, `${fixture.name} 未识别任何风险`).toBeGreaterThan(0);
    if (result.ok) assertNoResidue(result.svg, fixture.name);
    else expect(result.blockedReason).toBeTruthy();
    expect(result.truncated).toBe(false);
  });
}

test('恶意语料覆盖至少 30 类风险且类别齐全', () => {
  const categories = new Set<string>();
  for (const fixture of hostile) {
    const result = sanitizeSvg(fixture.source, { uid: fixture.name });
    for (const risk of result.risks) categories.add(risk.category);
  }
  // Every category the product declares must be reachable by some hostile
  // input in the corpus, so the report can never claim a silent class.
  const declared = Object.keys(CATEGORY_META);
  expect(declared.length).toBeGreaterThanOrEqual(30);
  for (const category of declared) {
    expect(categories.has(category), `缺少风险类别 ${category}`).toBe(true);
  }
  expect(hostile.length).toBeGreaterThanOrEqual(30);
});

for (const sample of demo) {
  test(`demo/${sample.name} 正常几何/渐变/文字完整保留`, () => {
    const result = sanitizeSvg(sample.source, { uid: `d${sample.name}` });
    expect(result.ok).toBe(true);
    expect(result.svg).toContain('<svg');
    expect(result.svg).toContain('viewBox');
    const sourceElements = (sample.source.match(/<(?:path|rect|circle|ellipse|line|polygon|polyline|text|lineargradient|radialgradient|pattern|filter|clipPath|use|stop|tspan)/gi) ?? []).length;
    const outputElements = (result.svg.match(/<(?:path|rect|circle|ellipse|line|polygon|polyline|text|linearGradient|radialGradient|pattern|filter|clipPath|use|stop|tspan)/g) ?? []).length;
    // Nothing but the XML declaration and stray styles should have vanished.
    expect(outputElements).toBeGreaterThanOrEqual(sourceElements - 2);
    assertNoResidue(result.svg, sample.name);
  });
}

test('连续净化同一文件两次仍得到互不冲突的命名空间', () => {
  const source = demo[0].source;
  const a = sanitizeSvg(source);
  const b = sanitizeSvg(source);
  expect(a.uid).not.toBe(b.uid);
  expect(a.svg).toContain(`id="svgroot-${a.uid}"`);
  expect(b.svg).toContain(`id="svgroot-${b.uid}"`);
});

test('超限输入被拦截且给出原因', () => {
  const huge = `<svg xmlns="http://www.w3.org/2000/svg">${'<g>'.repeat(20000)}</svg>`;
  const result = sanitizeSvg(huge, { limits: { maxElements: 5000 } });
  expect(result.ok).toBe(false);
  expect(result.blockedReason).toContain('拒绝');
  expect(result.risks.some((risk) => risk.category === 'malformed' || risk.category === 'size-limit')).toBe(true);
});

test('非 SVG 根节点被拦截', () => {
  const result = sanitizeSvg('<div xmlns="http://www.w3.org/1999/xhtml"><script>alert(1)</script></div>');
  expect(result.ok).toBe(false);
  expect(result.risks.some((risk) => risk.category === 'non-svg-root')).toBe(true);
});

test('raster data URI 保留而 svg/text data URI 移除', () => {
  const raster = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  const keep = sanitizeSvg(`<svg xmlns="http://www.w3.org/2000/svg"><image href="${raster}" width="40" height="40"/></svg>`);
  expect(keep.ok).toBe(true);
  expect(keep.svg).toContain('data:image/png;base64');
  expect(keep.risks.some((risk) => risk.action === 'neutralized')).toBe(true);

  const drop = sanitizeSvg('<svg xmlns="http://www.w3.org/2000/svg"><image href="data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=" width="40" height="40"/><rect width="20" height="20"/></svg>');
  expect(drop.svg).not.toContain('data:image/svg');
  expect(drop.ok).toBe(true);
});

test('异常数值被收敛，不会把图案移出视口', () => {
  const result = sanitizeSvg('<svg xmlns="http://www.w3.org/2000/svg"><g transform="translate(1e999 0) scale(1e999)"><rect width="20" height="20"/></g></svg>');
  expect(result.ok).toBe(true);
  expect(result.svg).not.toMatch(/1e999/);
  expect(result.risks.some((risk) => risk.category === 'numeric-abuse')).toBe(true);
});

test('@media 条件中的危险表达式整块剥离', () => {
  const result = sanitizeSvg('<svg xmlns="http://www.w3.org/2000/svg"><style>@media url(javascript:alert(1)) { .x{fill:red} } @media (min-width:100px) { .x{stroke:#000} }</style><rect class="x" width="20" height="20"/></svg>');
  expect(result.svg).not.toContain('javascript');
  expect(result.svg).toContain('@media (min-width:100px)');
});
