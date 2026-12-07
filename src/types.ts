// Shared domain types for the wall-clock annotation studio.

export type Side = 'left' | 'right';

export interface Pt {
  x: number;
  y: number;
}

/**
 * A tiny declarative SVG primitive. The same data is rendered by React
 * (on-screen) and serialized to a standalone SVG string (export), so the
 * exported file matches what the editor shows.
 */
export interface Prim {
  kind: 'line' | 'circle' | 'ellipse' | 'rect' | 'path' | 'polygon' | 'text';
  // line
  x1?: number;
  y1?: number;
  x2?: number;
  y2?: number;
  // circle / ellipse
  cx?: number;
  cy?: number;
  r?: number;
  rx?: number;
  ry?: number;
  // rect / text position
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  // path / polygon
  d?: string;
  points?: string;
  // text
  text?: string;
  fontSize?: number;
  fontWeight?: number | string;
  textAnchor?: 'start' | 'middle' | 'end';
  fontFamily?: string;
  letterSpacing?: number;
  // paint
  stroke?: string;
  strokeWidth?: number;
  fill?: string;
  opacity?: number;
  dash?: string;
  linecap?: 'butt' | 'round' | 'square';
  // tagging: primitives with the same partId are highlighted together
  partId?: string;
  /** invisible but still hit-testable */
  hit?: boolean;
}

export interface PartDef {
  id: string;
  name: string;
  /** default annotation anchor in clock-local coordinates */
  anchor: Pt;
  /** transparent hit region(s) drawn above the art */
  hit: Prim | Prim[];
}

export interface AnnotationSeed {
  id: string;
  partId: string;
  title: string;
  body: string;
  side: Side;
}

export interface ClockDef {
  id: string;
  name: string;
  tagline: string;
  /** clock-local design space */
  cw: number;
  ch: number;
  prims: Prim[];
  parts: PartDef[];
  annotations: AnnotationSeed[];
}

export interface SizePreset {
  key: string;
  label: string;
  hint: string;
  w: number;
  h: number;
}

/** User-editable annotation content (kept separate from geometry history). */
export interface AnnEdit {
  title: string;
  body: string;
  side: Side;
}

/** clockId -> annotation global id -> anchor in clock-local coords */
export type AnchorsState = Record<string, Record<string, Pt>>;

/** sizeKey -> annotation global id -> card top-y in canvas coords */
export type ManualState = Record<string, Record<string, number>>;

export type WarningKind = 'space' | 'cross';

export interface LayoutWarning {
  kind: WarningKind;
  /** annotation global ids involved, for on-diagram highlighting */
  ids: string[];
  /** short human readable line, numbers are resolved by the view */
  text: string;
}

export interface CardMetrics {
  titleLines: string[];
  bodyLines: string[];
  h: number;
}

export interface LaidCard {
  gid: string;
  clockId: string;
  annId: string;
  partId: string;
  number: number;
  side: Side;
  x: number;
  y: number;
  w: number;
  h: number;
  cy: number;
  fixed: boolean;
  metrics: CardMetrics;
  /** anchor position in canvas (scene) coordinates */
  anchor: Pt;
  /** anchor position in clock-local coordinates */
  anchorLocal: Pt;
}

export interface ClockTransform {
  ox: number;
  oy: number;
  scale: number;
}

export interface LayoutResult {
  W: number;
  H: number;
  cardW: number;
  leftCardX: number;
  rightCardX: number;
  elbowL: number;
  elbowR: number;
  clock: ClockTransform;
  cards: Record<string, LaidCard>;
  /** cards grouped per side in canonical (anchor-y) order */
  sideOrder: Record<Side, string[]>;
  warnings: LayoutWarning[];
  warningIds: Set<string>;
}

/** Snapshot of geometry-only state for one undo step (a drag gesture). */
export interface GeomSnapshot {
  anchors: AnchorsState;
  manual: ManualState;
}

export const gidOf = (clockId: string, annId: string): string => `${clockId}::${annId}`;

export const SIZE_PRESETS: SizePreset[] = [
  { key: 'large', label: '大画幅', hint: '1280 × 860', w: 1280, h: 860 },
  { key: 'medium', label: '中画幅', hint: '1080 × 740', w: 1080, h: 740 },
  { key: 'small', label: '小画幅', hint: '900 × 620', w: 900, h: 620 },
];

export const FONT_STACK =
  '"PingFang SC","Hiragino Sans GB","Microsoft YaHei","Noto Sans CJK SC",system-ui,-apple-system,"Segoe UI",sans-serif';
