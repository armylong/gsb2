import { PAPERS, type LayoutSettings } from '../model';

/** CSS 参考像素：1in = 96px = 25.4mm。 */
export const PX_PER_MM = 96 / 25.4;
export const mmToPx = (mm: number): number => mm * PX_PER_MM;

export interface Geometry {
  paperW: number;
  paperH: number;
  margin: number;
  /** 内容框宽度（纸张宽 - 左右页边距）。 */
  contentW: number;
  /** 内容框高度（纸张高 - 上下页边距）。 */
  contentH: number;
  /** 正文字号 px。 */
  fs: number;
  /** 脚注字号 px（随正文按比例缩小）。 */
  fnFs: number;
  /** 块前间距（校样里用显式等高占位，保证打包高度与渲染一致）。 */
  gapH1: number;
  gapH2: number;
  gapP: number;
  gapExample: number;
  /** 脚注区与正文之间至少保留的间距。 */
  fnTopGap: number;
  /** 脚注分隔线下方到第一条脚注的距离。 */
  fnRuleGap: number;
  /** 相邻脚注条目间距。 */
  fnEntryGap: number;
  /** “未完，下页继续”提示行的固定高度。 */
  hintH: number;
}

export function makeGeometry(s: Pick<LayoutSettings, 'paper' | 'marginMm' | 'fontSize'>): Geometry {
  const paper = PAPERS[s.paper];
  const paperW = mmToPx(paper.wMm);
  const paperH = mmToPx(paper.hMm);
  const margin = mmToPx(s.marginMm);
  const fs = s.fontSize;
  return {
    paperW,
    paperH,
    margin,
    contentW: paperW - margin * 2,
    contentH: paperH - margin * 2,
    fs,
    fnFs: Math.round(fs * 0.82 * 10) / 10,
    gapH1: fs * 1.45,
    gapH2: fs * 1.05,
    gapP: fs * 0.18,
    gapExample: fs * 0.95,
    fnTopGap: fs * 0.7,
    fnRuleGap: fs * 0.42,
    fnEntryGap: fs * 0.34,
    hintH: Math.round(fs * 1.55),
  };
}

/** 每种块在页内（非页首）的前间距。 */
export function gapBeforeBlock(type: string, g: Geometry): number {
  switch (type) {
    case 'h1':
      return g.gapH1;
    case 'h2':
      return g.gapH2;
    case 'example':
      return g.gapExample;
    default:
      return g.gapP;
  }
}
