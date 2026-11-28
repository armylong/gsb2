/**
 * 共享类型定义：二维剖面点与车削网格。
 *
 * 剖面是 r-y 半平面（r >= 0）上的一条闭合折线（多边形）：
 * 外底点 -> 外口点（外壁）-> 内口点（杯口）-> 内底点（内壁）-> 回到起点。
 * r 为旋转半径，y 为高度。r = 0 的点会落在旋转轴上（尖点/封口点）。
 */

export interface ProfilePoint {
  /** 半径（到旋转轴的距离），不能为负 */
  r: number;
  /** 高度 */
  y: number;
  /**
   * 硬折角标记：为 true 时该点进入与离开的两条环不共享顶点，
   * 车出来是清晰的棱；为 false 时相邻环共享顶点，着色平滑。
   */
  sharp?: boolean;
}

/** 纯数据网格：位置/法线是扁平数组，每 3 个 float 一个顶点。 */
export interface LatheMeshData {
  positions: number[];
  normals: number[];
  indices: number[];
  /** 逻辑顶点数（positions.length / 3） */
  vertexCount: number;
  /** 三角形面数（indices.length / 3） */
  faceCount: number;
  /** 是否为不完整的一圈（带两侧切口） */
  partial: boolean;
}

export interface LatheOptions {
  /** 圆周分段数，>= 3 */
  radialSegments: number;
  /** 扫掠角度（度），(0, 360]；360 表示完整一圈 */
  sweepDegrees: number;
}
