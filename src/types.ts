// 全部长度单位：毫米 (mm)，SVG 直接按毫米绘制，由 viewBox 控制屏幕缩放

/** 旋转角度，0/90/180/270，相对牌子原始宽高方向（顺时针） */
export type Rotation = 0 | 90 | 180 | 270;

/** 轴对齐矩形 */
export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** 牌子类型定义 */
export interface PlaqueType {
  id: string;
  name: string;
  /** 原始宽（纹向水平时的宽） */
  w: number;
  /** 原始高 */
  h: number;
  /** 是否有纹向限制 */
  grained: boolean;
  /** 允许的旋转角度（有纹向时通常只能 0/180） */
  allowedRotations: Rotation[];
  /** 计划制作总数 */
  count: number;
  color: string;
}

/** 纸板（可能有缺角、内部裁掉的矩形，统一用 holes 表示） */
export interface Sheet {
  id: string;
  name: string;
  w: number;
  h: number;
  /** 已裁掉的矩形（缺角就是贴着板边的矩形） */
  holes: Rect[];
  /** 从哪张板分出来的（余料溯源） */
  parentId?: string;
  /** 在父板上的原始位置，便于标注来源 */
  originInParent?: { x: number; y: number };
  note?: string;
}

/** 已放置（或正在拖动）的一块牌子 */
export interface Piece {
  id: string;
  typeId: string;
  /** 当前所在板；为空表示还在料堆里未放 */
  sheetId: string | null;
  /** 左上角坐标（未旋转坐标系下的包围盒左上角） */
  x: number;
  y: number;
  rotation: Rotation;
  /** 受参数修改影响的标记（尺寸/裁条宽度变更后逐块修正） */
  affected?: boolean;
  affectedReason?: string;
}

/** 一条不合格/提示信息，绑定到某块牌的某条边或整体 */
export interface PieceIssue {
  pieceId: string;
  kind: 'bounds' | 'hole' | 'collision' | 'grain' | 'affected';
  severity: 'error' | 'warn';
  message: string;
  /** 涉及的边：左/右/上/下，整体问题为空 */
  sides: Side[];
}

export type Side = 'left' | 'right' | 'top' | 'bottom';

/** 某条边到最近障碍物的空隙 */
export interface SideGap {
  side: Side;
  /** 空隙毫米数；null 表示该方向无重叠区间可测 */
  gap: number | null;
  /** 障碍物描述（板边 / 缺口 / 某牌子） */
  against: string;
}

/** 余料切割预览 */
export interface CutState {
  sheetId: string;
  /** 切出矩形（板坐标系） */
  rect: Rect;
  /** 刀路会经过的牌子 id */
  crossedPieceIds: string[];
  /** 完全落在余料内、将随余料搬走的牌子 id */
  containedPieceIds: string[];
}
