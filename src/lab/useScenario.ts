import { nextTick, onMounted, reactive, ref } from 'vue'
import type { AdjustProp, ChainRow, LayerMeta, LayerStyle, LogEntry } from './types'
import { analyzeChain, cloneStyle, displayValue, makeLog, toCss } from './stacking'
import { useStageProbe } from './useStageProbe'

interface ScenarioOptions {
  metas: LayerMeta[]
  defaultSelected: string
  anchor: string
  expectTopId?: string
}

/**
 * 每个演示区的统一运行时：
 * - styles：各元素可调样式（内联绑定，即时生效）
 * - selectedId：样例点选 / 参照列表点选双向同步
 * - chain：选中元素向外每层的真实计算样式
 * - logs：每次调整的层变化解释
 * - probe/check：悬停命中与检查判定
 */
export function useScenario(opts: ScenarioOptions) {
  const stageRef = ref<HTMLElement | null>(null)
  const metaMap = new Map(opts.metas.map((m) => [m.id, m]))
  const metaOf = (id: string): LayerMeta | undefined => metaMap.get(id)

  const styles = reactive<Record<string, LayerStyle>>({})
  for (const m of opts.metas) styles[m.id] = cloneStyle(m.defaultStyle)

  const selectedId = ref<string>(opts.defaultSelected)
  const chain = ref<ChainRow[]>([])
  const logs = ref<LogEntry[]>([])

  const probe = useStageProbe({
    stageRef,
    metaOf,
    anchor: opts.anchor,
    expectTopId: opts.expectTopId,
  })

  function stageEl(): HTMLElement | null {
    return stageRef.value
  }

  function rebuildChain() {
    const stage = stageEl()
    if (!stage) return
    const id = selectedId.value
    const el = stage.querySelector<HTMLElement>(`[data-el-id="${CSS.escape(id)}"]`)
    if (!el) {
      chain.value = []
      return
    }
    chain.value = analyzeChain(el, stage, metaOf)
  }

  function select(id: string) {
    if (!metaMap.has(id) && id !== '__stage__') return
    selectedId.value = id
    nextTick(rebuildChain)
  }

  /**
   * 应用一次样式调整。
   * 滑块拖拽会连续触发，这里按「目标+属性」做短时合并：
   * 画面立即更新；日志在停顿 ~320ms 后只记一条（from=本次手势起始值，to=最终值）。
   */
  const bursts = new Map<string, { from: string; to: string; timer: ReturnType<typeof setTimeout> }>()

  function patch(id: string, prop: AdjustProp, value: unknown) {
    const st = styles[id]
    const meta = metaMap.get(id)
    if (!st || !meta) return
    const key = `${id}:${prop}`
    const burst = bursts.get(key)
    const from = burst?.from ?? displayValue(prop, st)

    switch (prop) {
      case 'zIndex':
        st.zIndex = value as number | 'auto'
        break
      case 'position':
        st.position = value as LayerStyle['position']
        break
      case 'opacity':
        st.opacity = value as number
        break
      case 'overflow':
        st.overflow = value as LayerStyle['overflow']
        break
      case 'transform':
        st.transform = value as LayerStyle['transform']
        break
    }
    const to = displayValue(prop, st)

    if (burst) clearTimeout(burst.timer)
    const next: { from: string; to: string; timer: ReturnType<typeof setTimeout> } = {
      from,
      to,
      timer: setTimeout(() => {
        bursts.delete(key)
        nextTick(() => {
          rebuildChain()
          logs.value.unshift(makeLog(meta, prop, next.from, next.to, st, chain.value))
          if (logs.value.length > 14) logs.value.splice(14)
          probe.refreshCheck()
        })
      }, 320),
    }
    bursts.set(key, next)

    // 画面与参照链立即跟随
    nextTick(() => {
      rebuildChain()
      probe.refreshCheck()
    })
  }

  function resetElement(id: string) {
    const m = metaMap.get(id)
    if (!m) return
    styles[id] = cloneStyle(m.defaultStyle)
    nextTick(() => {
      rebuildChain()
      probe.refreshCheck()
    })
  }

  /** 一键恢复整个样例区到初始状态 */
  function resetAll() {
    for (const b of bursts.values()) clearTimeout(b.timer)
    bursts.clear()
    for (const m of opts.metas) styles[m.id] = cloneStyle(m.defaultStyle)
    logs.value = []
    selectedId.value = opts.defaultSelected
    nextTick(() => {
      rebuildChain()
      probe.refreshCheck()
    })
  }

  function styleOf(id: string): Record<string, string> {
    const st = styles[id]
    return st ? toCss(st) : {}
  }

  function selectedMeta(): LayerMeta | undefined {
    return metaMap.get(selectedId.value)
  }
  function selectedStyle(): LayerStyle | null {
    return styles[selectedId.value] ?? null
  }

  onMounted(() => {
    nextTick(rebuildChain)
    setTimeout(rebuildChain, 150)
  })

  return {
    stageRef,
    styles,
    metas: opts.metas,
    metaOf,
    selectedId,
    chain,
    logs,
    hover: probe.hover,
    check: probe.check,
    onPointerMove: probe.onPointerMove,
    onPointerLeave: probe.onPointerLeave,
    refreshCheck: probe.refreshCheck,
    select,
    patch,
    resetElement,
    resetAll,
    styleOf,
    selectedMeta,
    selectedStyle,
    rebuildChain,
  }
}

export type ScenarioApi = ReturnType<typeof useScenario>
