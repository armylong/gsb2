import { computed, reactive, ref } from 'vue'
import type {
  ControlKey,
  DerivedValues,
  StageConfig,
  StageMetrics,
} from '../types'
import { cardContentWidthFromPageWidth } from '../lib/layout'
import { evaluateText } from '../lib/expr'

export function uid(prefix = 'stage'): string {
  return `${prefix}-${Math.random().toString(36).slice(2, 8)}-${Date.now().toString(36).slice(-4)}`
}

function cloneConfig(c: StageConfig): StageConfig {
  return { ...c }
}

interface BatchState {
  label: string
  keys: ControlKey[]
  snapshot: StageConfig
  recorded: boolean
}

/**
 * 一个实验台的状态控制器：
 *  - config 是唯一驱动 iframe 画面的「已生效设定」
 *  - 历史以「一次修改」为单位；滑杆拖拽 / 聚焦后的连续 input 合并成一条历史
 *  - 预设载入、快照同步等一次改多项的操作也是一条历史，撤销一次全部恢复
 */
export function useStageController(initial: StageConfig) {
  const id = uid('stage')
  const config = reactive<StageConfig>(cloneConfig(initial))
  const past = ref<StageConfig[]>([])
  const future = ref<StageConfig[]>([])
  const lastLabel = ref<string>('')

  let batch: BatchState | null = null

  const canUndo = computed(() => past.value.length > 0)
  const canRedo = computed(() => future.value.length > 0)
  const historyDepth = computed(() => past.value.length)

  function pushPast(snapshot: StageConfig, label: string) {
    past.value.push(snapshot)
    if (past.value.length > 80) past.value.shift()
    future.value = []
    lastLabel.value = label
  }

  /** 开始一个可能包含多次连续输入的批次（滑杆 pointerdown / 输入框 focus） */
  function beginBatch(label: string, keys: ControlKey[]) {
    batch = { label, keys, snapshot: cloneConfig(config), recorded: false }
  }

  /** 批次内的实时修改：第一次真正改动时才把「改动前快照」压入历史 */
  function batchMutate(mutator: (c: StageConfig) => void) {
    if (batch && !batch.recorded) {
      pushPast(batch.snapshot, batch.label)
      batch.recorded = true
    }
    mutator(config)
  }

  function endBatch() {
    batch = null
  }

  /** 离散的一次提交（表达式输入合法提交、预设载入等） */
  function commit(label: string, keys: ControlKey[], mutator: (c: StageConfig) => void) {
    // 若恰好处于未结束批次，先收尾，避免快照错乱
    batch = null
    pushPast(cloneConfig(config), label)
    mutator(config)
    void keys
  }

  /** 整份替换（载入预设 / 参照快照），记为一条「带多项」的历史 */
  function replaceAll(next: StageConfig, label: string, keys: ControlKey[]) {
    batch = null
    pushPast(cloneConfig(config), label)
    Object.assign(config, cloneConfig(next))
    void keys
  }

  function undo(): boolean {
    const prev = past.value.pop()
    if (!prev) return false
    future.value.push(cloneConfig(config))
    Object.assign(config, prev)
    batch = null
    lastLabel.value = '撤销'
    return true
  }

  function redo(): boolean {
    const next = future.value.pop()
    if (!next) return false
    past.value.push(cloneConfig(config))
    Object.assign(config, next)
    batch = null
    lastLabel.value = '重做'
    return true
  }

  return {
    id,
    config,
    past,
    future,
    canUndo,
    canRedo,
    historyDepth,
    lastLabel,
    beginBatch,
    batchMutate,
    endBatch,
    commit,
    replaceAll,
    undo,
    redo,
  }
}

export type StageController = ReturnType<typeof useStageController>

/** 纯模型推导：不依赖浏览器，用于历史前后对比和案例卡片的预期数字 */
export function deriveConfig(c: StageConfig): DerivedValues {
  const root = c.rootFontSize
  const cardContentWidth = cardContentWidthFromPageWidth(c.pageWidth)
  const cardFontPx = evaluateText(c.cardFont, 'cardFont', {
    root,
    cardFont: root,
    innerFont: root,
    cardContentWidth,
  })
  const innerFontPx = evaluateText(c.innerFont, 'innerFont', {
    root,
    cardFont: Number.isNaN(cardFontPx) ? root : cardFontPx,
    innerFont: root,
    cardContentWidth,
  })
  const padCtx = {
    root,
    cardFont: Number.isNaN(cardFontPx) ? root : cardFontPx,
    innerFont: Number.isNaN(innerFontPx) ? root : innerFontPx,
    cardContentWidth,
  }
  return {
    rootFontPx: root,
    cardFontPx: Number.isFinite(cardFontPx) ? cardFontPx : 0,
    innerFontPx: Number.isFinite(innerFontPx) ? innerFontPx : 0,
    padLeftPx: evaluateText(c.padLeft, 'pad', padCtx),
    padRightPx: evaluateText(c.padRight, 'pad', padCtx),
    cardContentWidth,
  }
}

/** 用浏览器实测基准 + 我们的表达式展开，得到「说明值」（与 computed style 对照） */
export function deriveFromMetrics(c: StageConfig, m: StageMetrics): DerivedValues {
  const ctx = {
    root: m.rootFontPx,
    cardFont: m.cardFontPx,
    innerFont: m.innerFontPx,
    cardContentWidth: m.cardContentWidth,
  }
  return {
    rootFontPx: m.rootFontPx,
    cardFontPx: evaluateText(c.cardFont, 'cardFont', ctx),
    innerFontPx: evaluateText(c.innerFont, 'innerFont', ctx),
    padLeftPx: evaluateText(c.padLeft, 'pad', ctx),
    padRightPx: evaluateText(c.padRight, 'pad', ctx),
    cardContentWidth: m.cardContentWidth,
  }
}
