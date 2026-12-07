// 当前 3D/台面编辑器/三视图“实际”图层展示的高度台：
// 学生试摆，或求解器给出的某个方案（方案审阅模式）
import { computed } from 'vue'
import { state } from './store'
import { projectViews } from '../domain/views'
import type { Targets } from '../domain/types'

export function useActiveArrangement() {
  const heights = computed(() => {
    const i = state.solutionIdx
    if (i !== null && state.solve?.solutions[i]) return state.solve.solutions[i]
    return state.heights
  })

  /** 与当前展示高度台对应的三视图（方案模式下应与目标逐格一致） */
  const displayViews = computed<Targets>(() => projectViews(heights.value))

  const solutionView = computed(() => state.solutionIdx !== null)

  const solutionLabel = computed(() => {
    const i = state.solutionIdx
    if (i === null) return ''
    if (state.solve?.verdict === 'unique') return '唯一摆法'
    const pair = state.solve?.pair
    if (!pair) return `方案 ${i + 1}`
    if (i === pair.a) return '方案 A'
    if (i === pair.b) return '方案 B'
    return `方案 ${i + 1}`
  })

  // 差异标记只在 A/B 方案审阅模式出现，普通试摆时不干扰台面
  const diffKeySet = computed(() =>
    solutionView.value && state.solve?.pair
      ? new Set(state.solve.diffTiles.map((t) => `${t.x},${t.z}`))
      : new Set<string>(),
  )

  return { heights, displayViews, solutionView, solutionLabel, diffKeySet }
}
