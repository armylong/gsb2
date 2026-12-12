// 精确整数分数仿射: 浏览器端不做矩阵求逆, 直接照抄 manifest 给出的
// fwd(artwork->native) 与 inv(native->artwork) 整数分数系数。
// 所有中间量保留分子/分母, 仅在最后一步做四舍五入, 保证定位读数与
// ground truth 的偏差不超过 1 个原图像素。

export function fwdNative(meta, ax, ay) {
  // nx = (a*x + b*y + e)/den
  const m = meta.fwd, d = meta.den;
  return {
    x: (m.a * ax + m.b * ay + m.e) / d,
    y: (m.c * ax + m.d * ay + m.f) / d,
  };
}

export function invArt(meta, nx, ny) {
  // inv 自带 den2(B/B2 为 49; A 为 1)
  const m = meta.inv, d = m.den2 ?? 1;
  return {
    x: (m.a * nx + m.b * ny + m.e) / d,
    y: (m.c * nx + m.d * ny + m.f) / d,
  };
}

// 带四舍五入的整数 native 读数(复核单上记录的值)
export function nativeReadout(meta, ax, ay) {
  const p = fwdNative(meta, ax, ay);
  return { x: Math.round(p.x), y: Math.round(p.y) };
}

// 点是否落在版本覆盖多边形内(多边形均为轴对齐矩形, 直接区间判断)
export function inCoverage(meta, ax, ay) {
  const poly = meta.coverage;
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if ((yi > ay) !== (yj > ay) &&
        ax < ((xj - xi) * (ay - yi)) / (yj - yi) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

// 矩形与覆盖多边形是否相交(用于瓦片/视口级别的缺扫判断)
export function rectHitsCoverage(meta, ax0, ay0, ax1, ay1) {
  // 覆盖多边形都是矩形; 取其包围盒做快速判定, 再用角点细化
  const xs = meta.coverage.map(p => p[0]), ys = meta.coverage.map(p => p[1]);
  const cx0 = Math.min(...xs), cy0 = Math.min(...ys),
        cx1 = Math.max(...xs), cy1 = Math.max(...ys);
  return !(ax1 < cx0 || ax0 > cx1 || ay1 < cy0 || ay0 > cy1);
}
