// 几何变换与确定性的压线归属规则。
//
// 坐标系约定(与 SVG 一致, y 轴向下):
//   网格局部坐标 (u, v): 0 号格左上角为原点, u 沿列方向(向右), v 沿行方向(向下);
//   样片坐标 (x, y) 与 SVG viewBox 一致。
//   顺时针旋转角 a(度) 的变换为:
//     x = ox + u*cos(a) - v*sin(a)
//     y = oy + u*sin(a) + v*cos(a)
//   逆变换:
//     u =  cos(a)*(x-ox) + sin(a)*(y-oy)
//     v = -sin(a)*(x-ox) + cos(a)*(y-oy)

import type { FrameRect, GridConfig, LocalVec, Vec } from './types';

/** 坐标贴合容差(样片单位)。整数设计点 + 角度为整数时浮点误差约 1e-13。 */
export const EPS = 1e-6;

export function deg2rad(d: number): number {
  return (d * Math.PI) / 180;
}

export function gridAxes(grid: GridConfig): { cos: number; sin: number } {
  const a = deg2rad(grid.angleDeg);
  return { cos: Math.cos(a), sin: Math.sin(a) };
}

/** 网格局部 -> 样片坐标。 */
export function localToSample(grid: GridConfig, u: number, v: number): Vec {
  const { cos, sin } = gridAxes(grid);
  return {
    x: grid.ox + u * cos - v * sin,
    y: grid.oy + u * sin + v * cos,
  };
}

/** 样片坐标 -> 网格局部坐标。 */
export function sampleToLocal(grid: GridConfig, x: number, y: number): LocalVec {
  const { cos, sin } = gridAxes(grid);
  const dx = x - grid.ox;
  const dy = y - grid.oy;
  return {
    u: cos * dx + sin * dy,
    v: -sin * dx + cos * dy,
  };
}

/** 格子 (col,row) 的四个角(样片坐标), 顺序: 左上、右上、右下、左下。 */
export function cellCorners(grid: GridConfig, col: number, row: number): Vec[] {
  const s = grid.cell;
  const u0 = col * s;
  const v0 = row * s;
  return [
    localToSample(grid, u0, v0),
    localToSample(grid, u0 + s, v0),
    localToSample(grid, u0 + s, v0 + s),
    localToSample(grid, u0, v0 + s),
  ];
}

/** 网格外框四个角(样片坐标)。 */
export function gridOuterCorners(grid: GridConfig): Vec[] {
  return cellCorners(grid, 0, 0).map((_, i) => {
    const s = grid.cell;
    const u = i === 1 || i === 2 ? grid.cols * s : 0;
    const v = i === 2 || i === 3 ? grid.rows * s : 0;
    return localToSample(grid, u, v);
  });
}

export function rectContains(rect: FrameRect, p: Vec, eps = EPS): boolean {
  return (
    p.x >= rect.x - eps &&
    p.x <= rect.x + rect.w + eps &&
    p.y >= rect.y - eps &&
    p.y <= rect.y + rect.h + eps
  );
}

/** 点到轴对齐矩形周长(四条边线段)的最短距离。 */
export function distanceToRectPerimeter(rect: FrameRect, p: Vec): number {
  const left = rect.x;
  const right = rect.x + rect.w;
  const top = rect.y;
  const bottom = rect.y + rect.h;
  const dx = Math.max(left - p.x, 0, p.x - right);
  const dy = Math.max(top - p.y, 0, p.y - bottom);
  if (dx > 0 || dy > 0) {
    // 矩形外部: 到最近角/边的距离
    return Math.hypot(dx, dy);
  }
  // 矩形内部: 到最近一条边的距离
  return Math.min(p.x - left, right - p.x, p.y - top, bottom - p.y);
}

/** 点到矩形填充区域的有符号关系分类。 */
export function frameRelationOf(
  rect: FrameRect,
  p: Vec,
  radius: number,
): { relation: 'inside' | 'frame-line' | 'crosses-frame' | 'outside'; perimeterDist: number } {
  const dPerim = distanceToRectPerimeter(rect, p);
  const onLine = dPerim <= EPS;
  const centerInside = rectContains(rect, p);
  if (onLine) return { relation: 'frame-line', perimeterDist: dPerim };
  if (centerInside) {
    // 圆心在框内: 若圆边碰到/越过框线则为跨框
    return {
      relation: dPerim <= radius + EPS ? 'crosses-frame' : 'inside',
      perimeterDist: dPerim,
    };
  }
  // 圆心在框外
  return {
    relation: dPerim <= radius + EPS ? 'crosses-frame' : 'outside',
    perimeterDist: dPerim,
  };
}

/** 把坐标吸附到最近的格线序号; 不在容差内返回 null。 */
function snapLine(coord: number, step: number, count: number): number | null {
  const k = Math.round(coord / step);
  if (k < 0 || k > count) return null;
  if (Math.abs(coord - k * step) <= EPS) return k;
  return null;
}

export interface CenterLocate {
  col: number;
  row: number;
  boundary: import('./types').GridBoundaryKind;
  /** 归属规则的文字说明。 */
  rule: string;
  /** 吸附后的局部坐标(用于绘制/调试)。 */
  su: number;
  sv: number;
  inGrid: boolean;
}

/**
 * 口径一(按圆心落格)的确定性归属。
 *
 * 规则(与页面上展示的《计数规则》完全一致):
 *  R1 普通格内圆心: 按半开区间 [k*s, (k+1)*s) 落格。
 *  R2 恰好压在内部公共竖线上: 归竖线右侧的格(列号 = 线号)。
 *  R3 恰好压在内部公共横线上: 归横线下侧的格(行号 = 线号)。
 *  R4 恰好压在内部公共角上: 归右下方的格(列=竖线号, 行=横线号)。
 *  R5 恰好压在网格最外圈外框线(含外框与内部格线的交点):
 *     归唯一相邻的内侧格 —— 左/上外框归 0 列/0 行, 右/下外框归 末列/末行。
 *  R6 圆心在网格覆盖范围之外: 不归属任何格(记为「网格外」)。
 * 每条边界点因此恰好归一个格, 不会重复计数。
 */
export function locateCenter(grid: GridConfig, uRaw: number, vRaw: number): CenterLocate {
  const s = grid.cell;
  const { cols, rows } = grid;
  const U = cols * s;
  const V = rows * s;

  const ku = snapLine(uRaw, s, cols);
  const kv = snapLine(vRaw, s, rows);
  const su = ku === null ? uRaw : ku * s;
  const sv = kv === null ? vRaw : kv * s;

  // 完全在网格范围外(且不贴任何外框线)
  if (
    ku === null &&
    kv === null &&
    (su < -EPS || su > U + EPS || sv < -EPS || sv > V + EPS)
  ) {
    return {
      col: -1,
      row: -1,
      boundary: 'outside-grid',
      rule: `圆心局部坐标 (${uRaw.toFixed(1)}, ${vRaw.toFixed(1)}) 在网格 ${cols}×${rows} 覆盖范围外, 不计入任何格`,
      su,
      sv,
      inGrid: false,
    };
  }

  // ---- 角(两条线同时被压) ----
  if (ku !== null && kv !== null) {
    const outerV = ku === 0 || ku === cols;
    const outerH = kv === 0 || kv === rows;
    if (outerV && outerH) {
      const col = ku === cols ? cols - 1 : 0;
      const row = kv === rows ? rows - 1 : 0;
      const cornerName =
        ku === 0 && kv === 0
          ? '左上角'
          : ku === cols && kv === 0
            ? '右上角'
            : ku === 0 && kv === rows
              ? '左下角'
              : '右下角';
      return {
        col,
        row,
        boundary: 'outer-corner',
        rule: `圆心压在网格外框${cornerName}格角(线号 竖${ku}/横${kv}); 按外框规则归唯一相邻的内侧格: 第 ${col + 1} 列 · 第 ${row + 1} 行`,
        su,
        sv,
        inGrid: true,
      };
    }
    if (outerV) {
      // 压在左/右外框竖线 + 一条内部横线(T 形交点)
      const col = ku === cols ? cols - 1 : 0;
      const row = kv; // 内部横线: 归线下侧
      const side = ku === 0 ? '左' : '右';
      return {
        col,
        row,
        boundary: 'outer-line',
        rule: `圆心压在网格${side}外框线与第 ${kv + 1} 条横格线的交点; 外框线归相邻内侧列(第 ${col + 1} 列), 横格线按「归线下侧」归第 ${row + 1} 行`,
        su,
        sv,
        inGrid: true,
      };
    }
    if (outerH) {
      const row = kv === rows ? rows - 1 : 0;
      const col = ku; // 内部竖线: 归线右侧
      const side = kv === 0 ? '上' : '下';
      return {
        col,
        row,
        boundary: 'outer-line',
        rule: `圆心压在网格${side}外框线与第 ${ku + 1} 条竖格线的交点; 外框线归相邻内侧行(第 ${row + 1} 行), 竖格线按「归线右侧」归第 ${col + 1} 列`,
        su,
        sv,
        inGrid: true,
      };
    }
    // 内部公共角: 右下方格 (ku, kv)
    return {
      col: ku,
      row: kv,
      boundary: 'corner',
      rule: `圆心恰好压在内部公共角(竖线 ${ku} 与横线 ${kv} 交点); 公共角只归一个格 —— 按约定归右下方的第 ${ku + 1} 列 · 第 ${kv + 1} 行`,
      su,
      sv,
      inGrid: true,
    };
  }

  // ---- 只压一条竖线 ----
  if (ku !== null) {
    if (kv === null && (sv < -EPS || sv > V + EPS)) {
      return {
        col: -1,
        row: -1,
        boundary: 'outside-grid',
        rule: `圆心压在竖格线但纵向已超出网格范围, 记为网格外`,
        su,
        sv,
        inGrid: false,
      };
    }
    if (ku === 0 || ku === cols) {
      const col = ku === cols ? cols - 1 : 0;
      const row = Math.min(rows - 1, Math.max(0, Math.floor(sv / s)));
      const side = ku === 0 ? '左' : '右';
      return {
        col,
        row,
        boundary: 'outer-line',
        rule: `圆心压在网格${side}外框竖线; 外框上的圆心归唯一相邻内侧格 —— 第 ${col + 1} 列 · 第 ${row + 1} 行`,
        su,
        sv,
        inGrid: true,
      };
    }
    const col = ku; // 内部竖线 -> 右侧格
    const row = Math.min(rows - 1, Math.max(0, Math.floor(sv / s)));
    return {
      col,
      row,
      boundary: 'vertical-line',
      rule: `圆心恰好压在第 ${ku} 与第 ${ku + 1} 列之间的公共竖线; 压线圆心只归一个格 —— 归竖线右侧的第 ${col + 1} 列 · 第 ${row + 1} 行`,
      su,
      sv,
      inGrid: true,
    };
  }

  // ---- 只压一条横线 ----
  if (kv !== null) {
    if (su < -EPS || su > U + EPS) {
      return {
        col: -1,
        row: -1,
        boundary: 'outside-grid',
        rule: `圆心压在横格线但横向已超出网格范围, 记为网格外`,
        su,
        sv,
        inGrid: false,
      };
    }
    if (kv === 0 || kv === rows) {
      const row = kv === rows ? rows - 1 : 0;
      const col = Math.min(cols - 1, Math.max(0, Math.floor(su / s)));
      const side = kv === 0 ? '上' : '下';
      return {
        col,
        row,
        boundary: 'outer-line',
        rule: `圆心压在网格${side}外框横线; 外框上的圆心归唯一相邻内侧格 —— 第 ${col + 1} 列 · 第 ${row + 1} 行`,
        su,
        sv,
        inGrid: true,
      };
    }
    const row = kv; // 内部横线 -> 下侧格
    const col = Math.min(cols - 1, Math.max(0, Math.floor(su / s)));
    return {
      col,
      row,
      boundary: 'horizontal-line',
      rule: `圆心恰好压在第 ${kv} 与第 ${kv + 1} 行之间的公共横线; 压线圆心只归一个格 —— 归横线下侧的第 ${col + 1} 列 · 第 ${row + 1} 行`,
      su,
      sv,
      inGrid: true,
    };
  }

  // ---- 普通格内 ----
  const col = Math.floor(su / s);
  const row = Math.floor(sv / s);
  if (col < 0 || col >= cols || row < 0 || row >= rows) {
    return {
      col: -1,
      row: -1,
      boundary: 'outside-grid',
      rule: `圆心在网格覆盖范围外, 不计入任何格`,
      su,
      sv,
      inGrid: false,
    };
  }
  return {
    col,
    row,
    boundary: 'interior',
    rule: `圆心位于第 ${col + 1} 列 · 第 ${row + 1} 行格内`,
    su,
    sv,
    inGrid: true,
  };
}

/**
 * 口径二(整圆入格): 整个圆(旋转不改变圆)都落在某个格子的闭区间内才算该格。
 * 与格线相切视为仍在该格内(闭区间), 但圆一旦跨过任一格线/网格外框即不计入任何格。
 * 返回计入的格; 未计入时给出原因。
 */
export function locateWholeCircle(
  grid: GridConfig,
  u: number,
  v: number,
  radius: number,
): { cell: { col: number; row: number } | null; reason: string | null } {
  const s = grid.cell;
  const { cols, rows } = grid;
  const r = radius;

  // 先看圆心本身是否在网格内(圆太大时直接不可能)
  const c0 = Math.floor(u / s);
  const r0 = Math.floor(v / s);
  if (u < -EPS || v < -EPS || u > cols * s + EPS || v > rows * s + EPS) {
    return { cell: null, reason: '圆心已在网格覆盖范围外, 整圆不可能落入格内' };
  }
  // 候选格: 圆心所在格(压线时 floor 取左侧/上侧; 相切情形下含边界)
  const col = Math.min(cols - 1, Math.max(0, c0));
  const row = Math.min(rows - 1, Math.max(0, r0));
  const u0 = col * s;
  const v0 = row * s;
  const fits =
    u - r >= u0 - EPS &&
    u + r <= u0 + s + EPS &&
    v - r >= v0 - EPS &&
    v + r <= v0 + s + EPS;
  if (fits) {
    return {
      cell: { col, row },
      reason: null,
    };
  }
  // 给出具体跨线原因
  const problems: string[] = [];
  if (u - r < u0 - EPS) problems.push(`圆越过左格线(还差 ${(u0 - (u - r)).toFixed(1)} 单位)`);
  if (u + r > u0 + s + EPS) problems.push(`圆越过右格线(超出 ${(u + r - (u0 + s)).toFixed(1)} 单位)`);
  if (v - r < v0 - EPS) problems.push(`圆越过上格线(还差 ${(v0 - (v - r)).toFixed(1)} 单位)`);
  if (v + r > v0 + s + EPS) problems.push(`圆越过下格线(超出 ${(v + r - (v0 + s)).toFixed(1)} 单位)`);
  // 圆心压在线上时 floor 候选格可能不是圆实际所属侧, 直接判定为跨线
  if (Math.abs(u / s - Math.round(u / s)) * s <= EPS || Math.abs(v / s - Math.round(v / s)) * s <= EPS) {
    problems.push('圆心压在格线上, 圆必然跨线');
  }
  return {
    cell: null,
    reason: `整颗圆未完全落在任一格里: ${problems.join('; ')}`,
  };
}

/** 格子四边形与样片外框的范围判定(以格心是否在样片外框内为准)。 */
export function cellInSampleFrame(grid: GridConfig, frame: FrameRect, col: number, row: number): boolean {
  const s = grid.cell;
  const center = localToSample(grid, (col + 0.5) * s, (row + 0.5) * s);
  return rectContains(frame, center);
}
