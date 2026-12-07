// viewBox 统一为 400×400 的几何小工具
export interface Pt {
  x: number
  y: number
}

export function polar(cx: number, cy: number, r: number, angleDeg: number): Pt {
  const a = (angleDeg * Math.PI) / 180
  return { x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) }
}

export function rectD(x: number, y: number, w: number, h: number): string {
  return `M${x} ${y} H${x + w} V${y + h} H${x} Z`
}

/** 扇形（圆环上的一段），角度按顺时针、0° 指向右侧 */
export function wedgeD(
  cx: number,
  cy: number,
  rInner: number,
  rOuter: number,
  a0: number,
  a1: number,
): string {
  const p0 = polar(cx, cy, rOuter, a0)
  const p1 = polar(cx, cy, rOuter, a1)
  const p2 = polar(cx, cy, rInner, a1)
  const p3 = polar(cx, cy, rInner, a0)
  const large = a1 - a0 > 180 ? 1 : 0
  return [
    `M${p0.x.toFixed(2)} ${p0.y.toFixed(2)}`,
    `A${rOuter} ${rOuter} 0 ${large} 1 ${p1.x.toFixed(2)} ${p1.y.toFixed(2)}`,
    `L${p2.x.toFixed(2)} ${p2.y.toFixed(2)}`,
    `A${rInner} ${rInner} 0 ${large} 0 ${p3.x.toFixed(2)} ${p3.y.toFixed(2)}`,
    'Z',
  ].join(' ')
}

/** 花瓣：内、外两条弧围成的闭合曲线，mid 为指向角，half 为半张角 */
export function petalD(
  cx: number,
  cy: number,
  rInner: number,
  rOuter: number,
  mid: number,
  half: number,
): string {
  const a0 = mid - half
  const a1 = mid + half
  // 内弧两端、内弧中点、瓣尖
  const p0 = polar(cx, cy, rInner, a0)
  const p2 = polar(cx, cy, rInner, a1)
  const innerMid = polar(cx, cy, rInner, mid)
  const tip = polar(cx, cy, rOuter, mid)
  return [
    `M${p0.x.toFixed(2)} ${p0.y.toFixed(2)}`,
    // 外弧分两段，瓣尖作为真实端点（二次贝塞尔控制点不经过，不能直接拿瓣尖当控制点）
    `Q${polar(cx, cy, rOuter, a0).x.toFixed(2)} ${polar(cx, cy, rOuter, a0).y.toFixed(2)} ${tip.x.toFixed(2)} ${tip.y.toFixed(2)}`,
    `Q${polar(cx, cy, rOuter, a1).x.toFixed(2)} ${polar(cx, cy, rOuter, a1).y.toFixed(2)} ${p2.x.toFixed(2)} ${p2.y.toFixed(2)}`,
    // 内弧回到起点
    `Q${innerMid.x.toFixed(2)} ${innerMid.y.toFixed(2)} ${p0.x.toFixed(2)} ${p0.y.toFixed(2)}`,
    'Z',
  ].join(' ')
}

export function circleD(cx: number, cy: number, r: number): string {
  return `M${cx - r} ${cy} A${r} ${r} 0 1 0 ${cx + r} ${cy} A${r} ${r} 0 1 0 ${cx - r} ${cy} Z`
}
