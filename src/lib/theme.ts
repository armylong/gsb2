/**
 * 色阶与图案。
 *
 * 色阶：单一蓝相、由浅到深 5 级（参考色板的 sequential 蓝阶，已用 ordinal 校验：
 * 单色相、明度单调、相邻明度差 ≥ 0.06、最浅一级对底色 ≥ 2:1）。
 * 深色主题按「锚点翻转」：低值贴近深色底，高值最亮。
 * 类别数不足 5 时按需要取用色阶的前 N 级（N 少则用浅→深的连续子序列，仍单调）。
 *
 * 图案：缺数 = 斜线；无伞站不可折算 = 点；手工越界 = 交叉线。
 * 图案只给「非数值状态」用，永远与文字说明一同出现，不靠图案单独传达。
 */

export type ThemeName = 'light' | 'dark';

export interface Theme {
  name: ThemeName;
  surface: string;
  page: string;
  ink: string;
  inkSecondary: string;
  muted: string;
  grid: string;
  axis: string;
  border: string;
  /** 低值 → 高值 */
  ramp: string[];
  /** 图案线的颜色 */
  hatch: string;
  /** 图内数值标字的颜色（按底色亮度自动切换） */
  labelOnDark: string;
  labelOnLight: string;
}

export const THEMES: Record<ThemeName, Theme> = {
  light: {
    name: 'light',
    surface: '#fcfcfb',
    page: '#f9f9f7',
    ink: '#0b0b0b',
    inkSecondary: '#52514e',
    muted: '#898781',
    grid: '#e1e0d9',
    axis: '#c3c2b7',
    border: 'rgba(11,11,11,0.10)',
    ramp: ['#86b6ef', '#5598e7', '#2a78d6', '#1c5cab', '#0d366b'],
    hatch: 'rgba(11,11,11,0.42)',
    labelOnDark: '#ffffff',
    labelOnLight: '#0b0b0b',
  },
  dark: {
    name: 'dark',
    surface: '#1a1a19',
    page: '#0d0d0d',
    ink: '#f0efec',
    inkSecondary: '#c3c2b7',
    muted: '#898781',
    grid: '#2c2c2a',
    axis: '#383835',
    border: 'rgba(255,255,255,0.10)',
    // 深色底上翻转锚点：低值暗、高值亮
    ramp: ['#184f95', '#256abf', '#3987e5', '#6da7ec', '#9ec5f4'],
    hatch: 'rgba(240,239,236,0.50)',
    labelOnDark: '#ffffff',
    labelOnLight: '#0b0b0b',
  },
};

/** 取 N 级色阶：从色板中均匀挑出 N 个明度位置，始终保持低→高。 */
export function rampSteps(theme: ThemeName, n: number): string[] {
  const ramp = THEMES[theme].ramp;
  if (n <= 0) return [];
  if (n >= ramp.length) return [...ramp];
  if (n === 1) return [ramp[Math.floor(ramp.length / 2)]];
  return Array.from({ length: n }, (_, i) =>
    ramp[Math.round((i * (ramp.length - 1)) / (n - 1))],
  );
}

/** 填充底色的相对亮度，用于决定标字颜色。 */
function relLum(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  const lin = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

export function labelColor(theme: ThemeName, fill: string): string {
  return relLum(fill) < 0.36 ? THEMES[theme].labelOnDark : THEMES[theme].labelOnLight;
}

export function luminanceContrast(a: string, b: string): number {
  const [hi, lo] = [relLum(a), relLum(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/** 图案定义只画一次，供地图与图例的 <defs> 共用。 */
export function patternDefs(theme: ThemeName, idPrefix: string): string {
  const t = THEMES[theme];
  return `
    <pattern id="${idPrefix}-pat-missing" width="8" height="8" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
      <rect width="8" height="8" fill="none"/>
      <line x1="0" y1="0" x2="0" y2="8" stroke="${t.hatch}" stroke-width="1.6"/>
    </pattern>
    <pattern id="${idPrefix}-pat-no-stations" width="7" height="7" patternUnits="userSpaceOnUse">
      <rect width="7" height="7" fill="none"/>
      <circle cx="3.5" cy="3.5" r="1.5" fill="${t.hatch}"/>
    </pattern>
    <pattern id="${idPrefix}-pat-outside" width="9" height="9" patternUnits="userSpaceOnUse">
      <rect width="9" height="9" fill="none"/>
      <line x1="0" y1="0" x2="9" y2="9" stroke="${t.hatch}" stroke-width="1.2"/>
      <line x1="9" y1="0" x2="0" y2="9" stroke="${t.hatch}" stroke-width="1.2"/>
    </pattern>`;
}

export type FillKind =
  | { kind: 'bin'; fill: string }
  | { kind: 'pattern'; fill: string; pattern: 'missing' | 'no-stations' | 'outside' };

export function fillForState(
  theme: ThemeName,
  idPrefix: string,
  state: 'value' | 'missing' | 'no-stations' | 'below' | 'above',
  binIndex: number | null,
  binCount: number,
): FillKind {
  if (state === 'value' && binIndex !== null) {
    return { kind: 'bin', fill: rampSteps(theme, binCount)[binIndex] };
  }
  const pattern =
    state === 'missing' ? 'missing' : state === 'no-stations' ? 'no-stations' : 'outside';
  return {
    kind: 'pattern',
    fill: `url(#${idPrefix}-pat-${pattern})`,
    pattern,
  };
}
