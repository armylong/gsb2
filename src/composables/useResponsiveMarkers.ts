import {
  computed,
  nextTick,
  onBeforeUnmount,
  onMounted,
  ref,
  shallowRef,
  watch,
  type ComputedRef,
  type Ref,
  type ShallowRef,
} from 'vue'
import type { SourceMarker } from '../types'

/** 亚像素容差：小于 1px 的偏差视为放得下，避免小数像素误判 */
const EPS = 0.5
/**
 * 生长迟滞量：只有腾出比当前布局多出这么多像素时，才把标记从入口里放回来。
 * 收缩用 EPS（放不下立刻收），生长要留余量 —— 临界宽度就不会在两种结果间抖动。
 */
const GROW_SLACK = 12

export interface ResponsiveMarkersOptions {
  markers: Ref<SourceMarker[]>
  /** 已选 id 列表：选中态样式可能改变标记宽度，需要参与重算 */
  selectedIds: Ref<string[]>
  /** 标记行根元素（组件内的 .marker-row） */
  rootRef: ShallowRef<HTMLElement | null>
  /** 离屏测量层 */
  measureRef: ShallowRef<HTMLElement | null>
}

export interface MarkerLayout {
  /** 按原阅读顺序排列的可见标记 */
  visibleMarkers: ComputedRef<SourceMarker[]>
  /** 按原阅读顺序排列的被收纳标记 */
  hiddenMarkers: ComputedRef<SourceMarker[]>
  hasOverflow: ComputedRef<boolean>
  /** 当前可用宽度（px，已扣除标题保留位），调试用 */
  availWidth: Ref<number>
  /** 标记间距（px），调试用 */
  gapPx: Ref<number>
  recompute: () => void
}

export function useResponsiveMarkers(options: ResponsiveMarkersOptions): MarkerLayout {
  const { markers, selectedIds, rootRef, measureRef } = options

  const visibleIds = ref<string[]>([])
  const availWidth = ref(0)
  const gapPx = ref(8)

  const budgetEl = shallowRef<HTMLElement | null>(null)
  let budgetObserver: ResizeObserver | null = null
  let measureObserver: ResizeObserver | null = null

  /** 读取测量层里每个标记的真实渲染宽度 */
  const measureWidths = (): {
    chip: Map<string, number>
    overflow: Map<number, number>
    gap: number
  } => {
    const chip = new Map<string, number>()
    const overflow = new Map<number, number>()
    const layer = measureRef.value
    if (!layer) return { chip, overflow, gap: 8 }

    const styles = getComputedStyle(layer)
    const gap = Number.parseFloat(styles.columnGap || styles.gap || '') || 8

    layer.querySelectorAll<HTMLElement>('[data-mid]').forEach((el) => {
      chip.set(el.dataset.mid as string, el.getBoundingClientRect().width)
    })
    layer.querySelectorAll<HTMLElement>('[data-overflow]').forEach((el) => {
      overflow.set(Number(el.dataset.overflow), el.getBoundingClientRect().width)
    })
    return { chip, overflow, gap }
  }

  const recompute = (): void => {
    const budget = budgetEl.value
    if (!budget) return

    const { chip, overflow, gap } = measureWidths()
    gapPx.value = gap

    // 预算容器即标记行的宿主（data-marker-budget），其宽度是 flex
    // 已扣除标题保宽后的真实剩余空间，只由外层面板决定，
    // 不随标记内容变化，因此不会产生“内容撑宽 → 重新测量”的反馈环。
    // 末尾预留一个间距，避免最后一个元素贴边产生亚像素误判。
    const avail = Math.max(0, budget.clientWidth - gap)
    availWidth.value = avail

    const list = markers.value
    // 优先级升序、同优先级按原阅读顺序，决定“谁有资格留下”
    const ranked = list
      .map((marker, index) => ({ marker, index }))
      .sort((a, b) => a.marker.priority - b.marker.priority || a.index - b.index)

    const widthOf = (marker: SourceMarker): number => chip.get(marker.id) ?? 0
    const overflowWidth = (hiddenCount: number): number =>
      hiddenCount > 0 ? overflow.get(hiddenCount) ?? 0 : 0

    /** 一组可见标记按原顺序铺开后的总宽（含间距与“+N”入口） */
    const totalWidth = (visible: SourceMarker[]): number => {
      const hiddenCount = list.length - visible.length
      const pieces = visible.length + (hiddenCount > 0 ? 1 : 0)
      if (pieces === 0) return 0
      const chipsWidth = visible.reduce((sum, marker) => sum + widthOf(marker), 0)
      return chipsWidth + overflowWidth(hiddenCount) + (pieces - 1) * gap
    }

    // 贪心：从优先级最高的开始逐个放入，直到放不下为止
    let maxFit = 0
    for (let k = 1; k <= ranked.length; k += 1) {
      const candidate = ranked
        .slice(0, k)
        .map((item) => item.marker)
        // 渲染顺序始终还原为原阅读顺序，优先级只决定去留
        .sort(
          (a, b) => list.findIndex((m) => m.id === a.id) - list.findIndex((m) => m.id === b.id),
        )
      if (totalWidth(candidate) <= avail + EPS) {
        maxFit = k
      } else {
        break
      }
    }

    const currentLen = visibleIds.value.length
    let finalLen: number
    if (maxFit <= currentLen) {
      // 收缩：放不下立即收，避免溢出把标题顶掉
      finalLen = maxFit
    } else {
      // 生长：必须留出 GROW_SLACK 的真实余量才放回，跨过临界点不抖动
      let grown = currentLen
      for (let k = currentLen + 1; k <= maxFit; k += 1) {
        const candidate = ranked
          .slice(0, k)
          .map((item) => item.marker)
          .sort(
            (a, b) => list.findIndex((m) => m.id === a.id) - list.findIndex((m) => m.id === b.id),
          )
        if (totalWidth(candidate) <= avail - GROW_SLACK) {
          grown = k
        }
      }
      finalLen = grown
    }

    const nextIds = ranked.slice(0, finalLen).map((item) => item.marker.id)
    const joined = nextIds.join('|')
    if (joined !== visibleIds.value.join('|')) {
      visibleIds.value = nextIds
    }
  }

  const visibleSet = computed(() => new Set(visibleIds.value))
  const visibleMarkers = computed(() =>
    markers.value.filter((marker) => visibleSet.value.has(marker.id)),
  )
  const hiddenMarkers = computed(() =>
    markers.value.filter((marker) => !visibleSet.value.has(marker.id)),
  )

  // 数据变化：等 DOM（测量层）更新完再重算
  watch(
    [markers, selectedIds],
    () => {
      void nextTick(recompute)
    },
    { deep: true },
  )

  onMounted(() => {
    // 约定：组件放在带 data-marker-budget 的 flex 容器内，容器宽度即总预算
    budgetEl.value = rootRef.value?.closest<HTMLElement>('[data-marker-budget]') ?? null

    if (budgetEl.value && typeof ResizeObserver !== 'undefined') {
      budgetObserver = new ResizeObserver(() => recompute())
      budgetObserver.observe(budgetEl.value)
    }
    if (measureRef.value && typeof ResizeObserver !== 'undefined') {
      // 字体变大、文案变长、选中态样式变化都会反映在测量层尺寸上
      measureObserver = new ResizeObserver(() => recompute())
      measureObserver.observe(measureRef.value)
    }
    void nextTick(recompute)
  })

  onBeforeUnmount(() => {
    budgetObserver?.disconnect()
    measureObserver?.disconnect()
  })

  return {
    visibleMarkers,
    hiddenMarkers,
    hasOverflow: computed(() => hiddenMarkers.value.length > 0),
    availWidth,
    gapPx,
    recompute,
  }
}
