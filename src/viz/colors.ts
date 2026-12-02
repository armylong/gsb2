/** 分类色按实体固定分配：同一回次在深度轴与箱格中颜色一致 */
const SERIES = [
  'var(--series-1)',
  'var(--series-2)',
  'var(--series-3)',
  'var(--series-4)',
  'var(--series-5)',
  'var(--series-6)',
]

export function colorForRun(runIndex: number): string {
  return SERIES[runIndex % SERIES.length]
}

/** 黄色等浅色块上用深色文字，其余用白字 */
export function inkForRun(runIndex: number): string {
  return runIndex % SERIES.length === 3 ? 'var(--on-series-dark-ink)' : 'var(--on-series)'
}
