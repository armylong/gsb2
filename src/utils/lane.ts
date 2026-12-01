/** 泳道固定配色（卡片色条、泳道 chip、时间轴节点共用） */
const LANE_COLORS = [
  '#2563eb', // 1 蓝
  '#0d9488', // 2 青
  '#d97706', // 3 琥珀
  '#dc2626', // 4 红
  '#7c3aed', // 5 紫
  '#0891b2', // 6 天蓝
  '#be185d', // 7 品红
  '#4d7c0f', // 8 橄榄
]

export function laneColor(lane: number): string {
  return LANE_COLORS[(lane - 1) % LANE_COLORS.length]
}

/** 给颜色加透明度（用于浅色底） */
export function laneTint(lane: number, alpha = 0.12): string {
  const hex = laneColor(lane).replace('#', '')
  const r = parseInt(hex.slice(0, 2), 16)
  const g = parseInt(hex.slice(2, 4), 16)
  const b = parseInt(hex.slice(4, 6), 16)
  return `rgba(${r}, ${g}, ${b}, ${alpha})`
}
