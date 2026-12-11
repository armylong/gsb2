// 共享类型:纸面坐标系是整个复核的基准。所有缺损、备注、编号位置都以纸面像素坐标存储,
// 每个分段扫描通过自己的四角位置(仿射变换)挂到纸面上。

export interface Vec { x: number; y: number }

export type VersionId = 'A' | 'B';

export interface Segment {
  id: string;
  version: VersionId;
  /** 原始扫描图像素尺寸(全分辨率) */
  imgW: number;
  imgH: number;
  /** 图像四角 (0,0),(imgW,0),(imgW,imgH),(0,imgH) 在纸面上的位置。
   *  反向扫描的段这里角点顺序自然体现 180° 旋转。 */
  corners: [Vec, Vec, Vec, Vec];
  /** 瓦片金字塔最大层级(该层单张瓦片即可覆盖整段) */
  maxLevel: number;
}

export interface Defect {
  id: string;
  kind: 'point' | 'circle';
  /** 纸面坐标 */
  x: number;
  y: number;
  /** circle 的半径(纸面像素),point 为 0 */
  r: number;
  note: string;
}

export interface CheckPoint {
  id: string;
  /** 画在纸面上的细小编号 */
  serial: string;
  /** 纸面坐标 */
  x: number;
  y: number;
  /** 生成样卷时记录的、该位置在各版本原始扫描上的图像坐标(复核误差的基准) */
  expect: Record<VersionId, { seg: string; ix: number; iy: number } | null>;
}

export interface Manifest {
  paper: { w: number; h: number };
  tileSize: number;
  versions: Record<VersionId, { label: string }>;
  segments: Segment[];
  defects: Defect[];
  checks: CheckPoint[];
}
