/**
 * 标签防重叠（纯函数，便于单测）。
 * 输入每个候选标签在尺面上的像素位置与它需要的占位宽度，
 * 贪心保留互不覆盖的标签；被隐藏的只是「文字」，刻度线与值仍在。
 */
export interface LabelCandidate {
  index: number
  /** 标签锚点在尺面上的像素坐标（中心） */
  position: number
  /** 该标签渲染所需的像素宽度/高度 */
  size: number
}

export function selectNonOverlapping(
  candidates: LabelCandidate[],
  trackSize: number,
  gap = 8,
): Set<number> {
  if (trackSize <= 0) return new Set()
  const sorted = [...candidates].sort((a, b) => a.position - b.position)
  const kept = new Set<number>()
  let lastEnd = -Infinity
  for (const c of sorted) {
    const start = c.position - c.size / 2
    const end = c.position + c.size / 2
    // 只剔除相互覆盖的标签；边缘标签由容器内边距兜底，不因贴近尺端而隐藏
    if (start >= lastEnd + gap) {
      kept.add(c.index)
      lastEnd = end
    }
  }
  return kept
}

/** 粗略估算文本像素宽度：数字等宽处理，单位符号按全宽折算 */
export function estimateTextWidth(text: string, fontSize = 12): number {
  let width = 0
  for (const ch of text) {
    if (/[0-9.\-+]/.test(ch)) width += fontSize * 0.6
    else if (/\s/.test(ch)) width += fontSize * 0.3
    else width += fontSize * 0.95
  }
  return Math.ceil(width)
}
