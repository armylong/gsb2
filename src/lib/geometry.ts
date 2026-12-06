/**
 * 日晷几何层。
 *
 * 底板平面坐标（物理单位 mm）：
 *   x 轴指东（东正、西负）
 *   y 轴指北（北正、南负）
 *   原点 = 晷针底点（底板中心）
 * 板上方位标记 N/E/S/W 与该坐标绑定；"底板方向"用整体绕天顶旋转表示。
 *
 * 晷针两种课堂构型：
 *   polar  — 极轴晷针，指向天极，与板面夹角 = |纬度|（经典水平日晷）
 *   vertical — 垂直底板的直针（针影实验更直观）
 */

import {
  asinD,
  atan2D,
  cosD,
  daylight,
  norm180,
  polarDialHourLineAngle,
  sinD,
  sunVector,
  type Vec3,
} from './astronomy';
export type GnomonKind = 'polar' | 'vertical';

export interface Gnomon {
  kind: GnomonKind;
  /** 针物理长度 mm（极轴针指斜长；垂直针指竖直高度） */
  length: number;
}

/** 晷针（底点在原点）的单位方向向量（ENU） */
export function gnomonDirection(kind: GnomonKind, lat: number): Vec3 {
  if (kind === 'vertical') return { x: 0, y: 0, z: 1 };
  // 北半球指北天极（高度 = 纬度、方位正北）；南半球指南天极
  const alt = Math.abs(lat);
  const az = lat >= 0 ? 0 : 180;
  return {
    x: cosD(alt) * sinD(az),
    y: cosD(alt) * cosD(az),
    z: sinD(alt),
  };
}

/** 晷针尖端的 ENU 坐标（mm） */
export function gnomonTip(gnomon: Gnomon, lat: number): Vec3 {
  const d = gnomonDirection(gnomon.kind, lat);
  return {
    x: d.x * gnomon.length,
    y: d.y * gnomon.length,
    z: d.z * gnomon.length,
  };
}

export type ShadowStatus =
  | 'on-board' // 影尖落在板面内
  | 'off-board' // 太阳在地平线上，但影尖冲出板面
  | 'below-horizon'; // 太阳在地平线下，无日影

export interface ShadowResult {
  status: ShadowStatus;
  /** 影尖板坐标（mm）；地平线下为 null */
  point: { x: number; y: number } | null;
  /** 太阳高度角（度） */
  altitude: number;
  /** 太阳方位角（度，正北顺时针） */
  azimuth: number;
  /** 影长（mm，底点到影尖）；地平线下为 null */
  shadowLength: number | null;
}

export interface BoardSpec {
  /** 板面边长（正方形，mm） */
  size: number;
  /**
   * 底板方向：板上 N 标记相对真北的偏角（度，顺时针为正）。
   * 0 = 板正向（N 朝真北）；用于旧板转动对比。
   */
  rotation: number;
}

/**
 * 计算某时角下的针影。
 * 影尖 = 针尖沿 -太阳方向 投到 z=0 平面：
 *   P = tip - s · sun，取 z 分量为 0 解 s，再取 x/y。
 */
export function computeShadow(
  lat: number,
  decl: number,
  hourAngle: number,
  gnomon: Gnomon,
  board: BoardSpec,
): ShadowResult {
  const sun = sunVector(lat, decl, hourAngle);
  const altitude = asinD(sun.z);
  const azimuth = atan2D(sun.x, sun.y);

  if (sun.z <= 1e-9) {
    return {
      status: 'below-horizon',
      point: null,
      altitude,
      azimuth,
      shadowLength: null,
    };
  }

  const tip = gnomonTip(gnomon, lat);
  const s = tip.z / sun.z;
  const worldX = tip.x - s * sun.x;
  const worldY = tip.y - s * sun.y;

  // 世界 ENU -> 板坐标：板被整体旋转了 rotation（顺时针），
  // 板坐标相对世界反向旋转。
  const p = rotatePoint({ x: worldX, y: worldY }, -board.rotation);
  const half = board.size / 2;
  const onBoard =
    Math.abs(p.x) <= half + 1e-9 && Math.abs(p.y) <= half + 1e-9;

  return {
    status: onBoard ? 'on-board' : 'off-board',
    point: p,
    altitude,
    azimuth,
    shadowLength: Math.hypot(worldX, worldY),
  };
}

/** 平面点旋转（度，顺时针为正） */
export function rotatePoint(
  p: { x: number; y: number },
  angleDeg: number,
): { x: number; y: number } {
  const c = cosD(angleDeg);
  const s = sinD(angleDeg);
  return { x: p.x * c + p.y * s, y: -p.x * s + p.y * c };
}

/** 板坐标 -> 世界 ENU 平面坐标 */
export function boardToWorld(
  p: { x: number; y: number },
  boardRotation: number,
): { x: number; y: number } {
  return rotatePoint(p, boardRotation);
}

export interface ExitMark {
  /** 影线与板边的交点（板坐标 mm） */
  exit: { x: number; y: number };
  /** 出界方向（板坐标内角度，自正北顺时针，度） */
  direction: number;
  /** 冲出的边 */
  edge: 'N' | 'S' | 'E' | 'W';
}

/**
 * 求底点→影尖射线与正方形板边的交点与出界方向。
 * 影尖在板外时调用。
 */
export function boardExit(
  point: { x: number; y: number },
  boardSize: number,
): ExitMark {
  const half = boardSize / 2;
  const scaleX = point.x !== 0 ? half / Math.abs(point.x) : Infinity;
  const scaleY = point.y !== 0 ? half / Math.abs(point.y) : Infinity;
  const k = Math.min(scaleX, scaleY);
  const exit = { x: point.x * k, y: point.y * k };
  const edge: ExitMark['edge'] =
    scaleX < scaleY ? (point.x > 0 ? 'E' : 'W') : point.y > 0 ? 'N' : 'S';
  return { exit, direction: atan2D(point.x, point.y), edge };
}

/** 白天一串时刻的影尖采样 */
export interface ShadowTrackPoint extends ShadowResult {
  hourAngle: number;
  /** 太阳时分钟数 0..1440 */
  solarMinuteOfDay: number;
  exit: ExitMark | null;
}

/**
 * 按固定分钟步长采样白天影迹。
 * 只收录地平线上的时刻；出界点带 exit 标记。
 * 极夜（无日出）返回空数组，由调用方按 polar-night 处理。
 */
export function shadowTrack(
  lat: number,
  decl: number,
  gnomon: Gnomon,
  board: BoardSpec,
  stepMinutes = 30,
): ShadowTrackPoint[] {
  const info = daylight(lat, decl);
  if (info.kind === 'polar-night') return [];

  const maxH =
    info.kind === 'polar-day' ? 180 : (info.riseHourAngle as number);
  // 留一点点余量，避免端点恰在地平线上产生无穷影长
  const limit = Math.max(0, maxH - 0.5);
  const points: ShadowTrackPoint[] = [];
  for (let m = 0; m <= 1440; m += stepMinutes) {
    const H = (m - 720) * 0.25; // 分钟 -> 时角度
    if (Math.abs(H) > limit) continue;
    const r = computeShadow(lat, decl, H, gnomon, board);
    if (r.status === 'below-horizon') continue;
    points.push({
      ...r,
      hourAngle: H,
      solarMinuteOfDay: m,
      exit: r.status === 'off-board' && r.point ? boardExit(r.point, board.size) : null,
    });
  }
  return points;
}

/**
 * 经典极轴晷针的整数时刻刻线（板坐标系，刻线一旦刻好就与板固连，
 * 不含板的整体旋转角——旋转由 computeShadow 把世界影尖变换进板坐标来对照）。
 * 每条刻线从内圈 r0 画到外圈 r1；正午线沿板的子午线。
 */
export interface HourLine {
  hour: number;
  hourAngle: number;
  /** 板坐标方位角（度，自板上 N 标记顺时针） */
  boardAzimuth: number;
  inner: { x: number; y: number };
  outer: { x: number; y: number };
}

export function polarHourLines(
  lat: number,
  boardSize: number,
  hours: number[] = [6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18],
  r0 = 18,
  r1Fraction = 0.92,
): HourLine[] {
  const outerR = (boardSize / 2) * r1Fraction;
  const meridianAz = lat >= 0 ? 0 : 180;
  return hours.map((hour) => {
    const H = (hour - 12) * 15;
    // 公式角相对子午线；子午线在北半球朝北、南半球朝南
    const a = polarDialHourLineAngle(lat, H);
    const boardAzimuth = meridianAz + a;
    return {
      hour,
      hourAngle: H,
      boardAzimuth,
      inner: polarPoint(boardAzimuth, r0),
      outer: polarPoint(boardAzimuth, outerR),
    };
  });
}

/** 板坐标内：极坐标（方位角自正北顺时针）-> 直角坐标 */
export function polarPoint(azimuthDeg: number, r: number): { x: number; y: number } {
  return { x: r * sinD(azimuthDeg), y: r * cosD(azimuthDeg) };
}

/** 旧板换纬度对比结果 */
export interface LegacyComparison {
  /** 旧板纬度 */
  oldLat: number;
  /** 新位置纬度 */
  newLat: number;
  /** 旧板相对新位置板坐标的旋转角（度） */
  rotation: number;
  /** 整数时刻偏差（分钟，正=旧刻线时刻偏晚）；极夜或地平线下为 null */
  deviations: { hour: number; deviationMin: number | null }[];
}

/**
 * 旧板（按 oldLat 刻好、整体转动 rotation 后）搬到 newLat 使用。
 * 旧刻线固连在板坐标内；新位置的真实影尖经板旋转变换进同一板坐标后，
 * 比较两者方位差，再按新纬度的极轴刻线关系折算成分钟偏差。
 *
 * 偏差约定（便于课堂表述）：
 *   正数 = 旧板读数比真实太阳时"快"（影子落在更晚时刻的刻线一侧）
 *   负数 = 旧板读数偏慢
 *
 * 仅对极轴晷针严格成立；垂直针给出的是几何方位差的等效折算。
 */
export function compareLegacyDial(
  oldLat: number,
  newLat: number,
  decl: number,
  rotation: number,
  gnomon: Gnomon,
  board: BoardSpec,
  hours = [8, 9, 10, 11, 12, 13, 14, 15, 16],
): LegacyComparison {
  const oldLines = polarHourLines(oldLat, board.size, hours);
  const deviations = hours.map((hour, i) => {
    const H = (hour - 12) * 15;
    // 真实影尖：世界坐标计算，再变换到转动后的板坐标
    const r = computeShadow(newLat, decl, H, gnomon, {
      ...board,
      rotation,
    });
    if (r.status === 'below-horizon' || !r.point) {
      return { hour, deviationMin: null };
    }
    const shadowAz = atan2D(r.point.x, r.point.y);
    const lineAz = oldLines[i].boardAzimuth;
    // 影子相对旧刻线的方位差：影子在刻线顺时针侧 => 旧板读数偏快
    const deltaAz = norm180(shadowAz - lineAz);
    // 由 tan(A)=sin|φ|·tan(H) 反推等效时角差，再换算分钟
    const dH =
      Math.atan(
        Math.tan(deltaAz * (Math.PI / 180)) /
          Math.sin(Math.abs(newLat) * (Math.PI / 180)),
      ) *
      (180 / Math.PI);
    return { hour, deviationMin: Math.round((dH / 15) * 60) };
  });
  return { oldLat, newLat, rotation, deviations };
}
