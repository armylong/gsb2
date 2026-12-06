/**
 * 天文计算层：全部基于"简化太阳"模型。
 * 约定：
 *  - 角度对外一律用度，内部三角函数用弧度
 *  - 地平坐标 ENU：x 指东、y 指北、z 指天顶
 *  - 方位角 az：自正北顺时针，0°=北、90°=东、180°=南、270°=西
 *  - 不使用当地时区，钟面时间由"太阳时 + 固定偏移"模拟，便于课堂讲解
 */

export const DEG2RAD = Math.PI / 180;
export const RAD2DEG = 180 / Math.PI;

export type Vec3 = { x: number; y: number; z: number };

/** 把角度规范化到 [0, 360) */
export function norm360(deg: number): number {
  return ((deg % 360) + 360) % 360;
}

/** 把角度规范化到 (-180, 180] */
export function norm180(deg: number): number {
  let d = norm360(deg);
  if (d > 180) d -= 360;
  return d;
}

export function sinD(deg: number): number {
  return Math.sin(deg * DEG2RAD);
}

export function cosD(deg: number): number {
  return Math.cos(deg * DEG2RAD);
}

export function tanD(deg: number): number {
  return Math.tan(deg * DEG2RAD);
}

export function atan2D(y: number, x: number): number {
  return norm360(Math.atan2(y, x) * RAD2DEG);
}

export function asinD(v: number): number {
  return Math.asin(Math.max(-1, Math.min(1, v))) * RAD2DEG;
}

/**
 * 太阳赤纬（度），Cooper 简化式。
 * @param dayOfYear 1..366
 */
export function solarDeclination(dayOfYear: number): number {
  return -23.45 * cosD((360 / 365) * (dayOfYear + 10));
}

/**
 * 太阳的地平坐标单位向量（ENU，东-北-天）。
 * @param lat      纬度（度，南纬为负）
 * @param decl     当日赤纬（度）
 * @param hourAngle 时角（度），太阳时 12:00 为 0，每小时 15°，下午为正
 */
export function sunVector(lat: number, decl: number, hourAngle: number): Vec3 {
  const phi = lat * DEG2RAD;
  const delta = decl * DEG2RAD;
  const H = hourAngle * DEG2RAD;
  const x = -Math.cos(delta) * Math.sin(H);
  const y =
    Math.cos(phi) * Math.sin(delta) - Math.sin(phi) * Math.cos(delta) * Math.cos(H);
  const z =
    Math.sin(phi) * Math.sin(delta) + Math.cos(phi) * Math.cos(delta) * Math.cos(H);
  return { x, y, z };
}

/** 太阳高度角（度），地平线以上为正 */
export function sunAltitude(lat: number, decl: number, hourAngle: number): number {
  const s = sunVector(lat, decl, hourAngle);
  return asinD(s.z);
}

/** 太阳方位角（度，自正北顺时针） */
export function sunAzimuth(lat: number, decl: number, hourAngle: number): number {
  const s = sunVector(lat, decl, hourAngle);
  return atan2D(s.x, s.y);
}

export type DaylightKind = 'normal' | 'polar-day' | 'polar-night';

export interface DaylightInfo {
  kind: DaylightKind;
  /** 日出/日落时角（度，正数）；极昼极夜时为 null */
  riseHourAngle: number | null;
  /** 太阳上中天高度角（度） */
  noonAltitude: number;
}

/**
 * 计算当日昼夜情况。
 * 日出/日落按高度角 = 0 判定（不考虑蒙气差与太阳半径，课堂模型足够）。
 */
export function daylight(lat: number, decl: number): DaylightInfo {
  const phi = lat * DEG2RAD;
  const delta = decl * DEG2RAD;
  const cosH0 = -Math.tan(phi) * Math.tan(delta);
  const noonAltitude = asinD(
    Math.sin(phi) * Math.sin(delta) + Math.cos(phi) * Math.cos(delta),
  );
  if (cosH0 < -1) {
    return { kind: 'polar-day', riseHourAngle: null, noonAltitude };
  }
  if (cosH0 > 1) {
    return { kind: 'polar-night', riseHourAngle: null, noonAltitude };
  }
  return {
    kind: 'normal',
    riseHourAngle: Math.acos(cosH0) * RAD2DEG,
    noonAltitude,
  };
}

/**
 * 经典水平日晷（极轴晷针）的刻线角公式：
 * tan(A) = sin(纬度) · tan(时角)
 * 返回自晷面子午线（北半球指向北、南半球指向南）量起的刻线角，单位度。
 * 上午为负、下午为正。
 */
export function polarDialHourLineAngle(lat: number, hourAngle: number): number {
  return Math.atan(Math.sin(Math.abs(lat) * DEG2RAD) * Math.tan(hourAngle * DEG2RAD)) *
    RAD2DEG;
}
