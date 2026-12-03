import type { Align, ProofData, SegmentKey, Variant } from './types';

/**
 * 章面几何与容量配置。
 * SVG 统一使用 400x400 的 viewBox，所有比较页尺幅一致，
 * 窄边版只是把外圈半径和字号调小，从而更早出现“放不下”。
 */
export interface SegmentLayout {
  /** 总字数上限（不含换行符） */
  maxChars: number;
  /** 最多允许的断行数 */
  maxLines: number;
  /** 单行可容纳字数（超出即放不下） */
  maxLineChars: number;
}

export interface VariantLayout {
  key: Variant;
  label: string;
  /** 外圈文字所在弧线半径 */
  ringRadius: number;
  /** 外圈弧线允许的张角（度），决定窄边容量 */
  ringSweepDeg: number;
  ringFontSize: number;
  titleFontSize: number;
  signatureFontSize: number;
  /** 中心文字块宽度（SVG 用户单位） */
  centerWidth: number;
  /** 标题块（多行）垂直方向顶/底边界 */
  titleY: number;
  titleLineHeight: number;
  signatureY: number;
  segments: Record<SegmentKey, SegmentLayout>;
}

export const VIEWBOX = 400;
export const CENTER = VIEWBOX / 2;

export const LAYOUTS: Record<Variant, VariantLayout> = {
  standard: {
    key: 'standard',
    label: '常规边',
    ringRadius: 178,
    ringSweepDeg: 150,
    ringFontSize: 17,
    titleFontSize: 30,
    signatureFontSize: 18,
    centerWidth: 190,
    titleY: 150,
    titleLineHeight: 36,
    signatureY: 262,
    segments: {
      title: { maxChars: 16, maxLines: 3, maxLineChars: 8 },
      signature: { maxChars: 14, maxLines: 2, maxLineChars: 12 },
      ring: { maxChars: 32, maxLines: 1, maxLineChars: 32 },
    },
  },
  narrow: {
    key: 'narrow',
    label: '窄边',
    ringRadius: 158,
    ringSweepDeg: 110,
    ringFontSize: 13,
    titleFontSize: 26,
    signatureFontSize: 15,
    centerWidth: 170,
    titleY: 154,
    titleLineHeight: 31,
    signatureY: 256,
    segments: {
      title: { maxChars: 12, maxLines: 2, maxLineChars: 6 },
      signature: { maxChars: 10, maxLines: 1, maxLineChars: 10 },
      ring: { maxChars: 18, maxLines: 1, maxLineChars: 18 },
    },
  },
};

/** 单行文本（不含换行） */
export function splitLines(text: string): string[] {
  if (text.length === 0) return [];
  return text.split('\n');
}

/** 总字数：忽略换行符，其余字符（含空格）都计数 */
export function countChars(text: string): number {
  return text.replace(/\n/g, '').length;
}

export interface FitResult {
  lines: string[];
  charCount: number;
  lineCount: number;
  /** 字数超限 */
  charsOverflow: boolean;
  /** 断行超限 */
  linesOverflow: boolean;
  /** 存在单行放不下 */
  lineWidthOverflow: boolean;
  /** 超宽的行号（0 起） */
  overflowLineIndexes: number[];
  fits: boolean;
}

export function fitSegment(text: string, key: SegmentKey, variant: Variant): FitResult {
  const layout = LAYOUTS[variant].segments[key];
  const lines = splitLines(text);
  const charCount = countChars(text);
  const overflowLineIndexes = lines
    .map((line, i) => (line.length > layout.maxLineChars ? i : -1))
    .filter((i) => i >= 0);
  const charsOverflow = charCount > layout.maxChars;
  const linesOverflow = lines.length > layout.maxLines;
  const lineWidthOverflow = overflowLineIndexes.length > 0;
  return {
    lines,
    charCount,
    lineCount: lines.length,
    charsOverflow,
    linesOverflow,
    lineWidthOverflow,
    overflowLineIndexes,
    fits: !charsOverflow && !linesOverflow && !lineWidthOverflow,
  };
}

export type ProofFit = Record<SegmentKey, FitResult>;

export function fitProof(proof: ProofData, variant: Variant): ProofFit {
  return {
    title: fitSegment(proof.title.text, 'title', variant),
    signature: fitSegment(proof.signature.text, 'signature', variant),
    ring: fitSegment(proof.ring.text, 'ring', variant),
  };
}

export function emptyProof(): ProofData {
  return {
    title: { text: '', align: 'center' },
    signature: { text: '', align: 'center' },
    ring: { text: '', align: 'center' },
  };
}

/** 段是否为空（全空白或空串都视为该段缺失） */
export function isSegmentEmpty(text: string): boolean {
  return countChars(text.trim()) === 0;
}

/** 外圈弧线路径：顶部居中，开口朝下的弧 */
export function ringArcPath(radius: number, sweepDeg: number): string {
  const half = (sweepDeg / 2) * (Math.PI / 180);
  const x1 = CENTER - radius * Math.sin(half);
  const y = CENTER - radius * Math.cos(half);
  const x2 = CENTER + radius * Math.sin(half);
  return `M ${x1.toFixed(2)} ${y.toFixed(2)} A ${radius} ${radius} 0 0 1 ${x2.toFixed(2)} ${y.toFixed(2)}`;
}

/** 沿弧文字的 startOffset，保证弧顶居中 */
export const RING_CENTER_OFFSET = '50%';

export function alignToSvg(align: Align): 'start' | 'middle' | 'end' {
  if (align === 'left') return 'start';
  if (align === 'right') return 'end';
  return 'middle';
}
