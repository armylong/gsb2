import { computed, nextTick, ref, type ComputedRef, type Ref } from 'vue'
import type { FieldAnchor, Issue, LocateResult, StepNavigator } from './types'

const FLASH_CLASS = 'error-nav-flash'
const FLASH_MS = 1800

function raf(): Promise<void> {
  return new Promise((resolve) => requestAnimationFrame(() => resolve()))
}

/**
 * ErrorHub —— 一个表单实例一个。持有当前问题列表、字段锚点注册表与
 * 「定位 / 上一项 / 下一项 / 回摘要」的全部焦点逻辑。
 *
 * 它不认识任何业务字段，也不关心校验规则从哪来：表单侧的控制器把
 * Issue 列表 publish 进来即可。
 */
export class ErrorHub {
  /** 当前应在摘要中列出的问题（已按 order / 发布顺序排好） */
  readonly issues: Ref<Issue[]> = ref<Issue[]>([])

  /** 摘要面板是否展开（提交出错后打开） */
  readonly summaryOpen: Ref<boolean> = ref(false)

  /** 最近一次显式定位的问题 id（摘要点击 / 上下项） */
  readonly activeIssueId: Ref<string | null> = ref<string | null>(null)

  /** 最近一次定位的字段 key —— 即使该问题随后被修好、从列表消失，
   *  字段旁的「下一项」按钮仍可凭它保持在原处 */
  readonly activeFieldKey: Ref<string | null> = ref<string | null>(null)

  /** 正在进行延迟检查的车道数（供摘要显示「检查中」） */
  readonly pendingCount: Ref<number> = ref(0)

  /** 摘要标题元素，提交后把焦点移到这里，键盘用户立刻进入摘要 */
  summaryHeadingEl: HTMLElement | null = null

  /** 表单根元素，默认在其中按 data-field-key 找控件 */
  private rootEl: HTMLElement | null = null

  private anchors = new Map<string, FieldAnchor>()
  private stepNavigator: StepNavigator | null = null

  /** activeIssueId 从列表消失时，它在旧列表中的下标（用于「下一项」游标） */
  private removedCursorIndex: number | null = null

  readonly hasIssues: ComputedRef<boolean> = computed(() => this.issues.value.length > 0)

  /** 当前游标在列表中的下标；active 问题已消失时回退到被移除位置 */
  readonly cursorIndex: ComputedRef<number> = computed(() => {
    const list = this.issues.value
    const idx = list.findIndex((i) => i.id === this.activeIssueId.value)
    if (idx !== -1) return idx
    if (this.removedCursorIndex !== null) return Math.min(this.removedCursorIndex, Math.max(list.length - 1, 0))
    return list.length ? 0 : -1
  })

  readonly canPrev: ComputedRef<boolean> = computed(() => this.cursorIndex.value > 0)
  readonly canNext: ComputedRef<boolean> = computed(() => {
    const i = this.cursorIndex.value
    return i >= 0 && i < this.issues.value.length - 1
  })

  /**
   * 字段旁「修好了，去下一项」按钮是否应有目标：
   * - 该字段的问题还在列表中 → 它后面还有条目；
   * - 该字段的问题已被修好移除 → 移除游标指向的后继条目仍存在
   *   （覆盖「修好倒数第二项 → 跳到最后一项」这个边界）。
   */
  readonly canAdvanceActiveField: ComputedRef<boolean> = computed(() => {
    const key = this.activeFieldKey.value
    if (!key) return false
    const list = this.issues.value
    const here = list.findIndex((i) => i.fieldKey === key)
    if (here !== -1) return here + 1 < list.length
    const idx = this.removedCursorIndex ?? 0
    return idx >= 0 && idx < list.length
  })

  attachRoot(el: HTMLElement | null): void {
    this.rootEl = el
  }

  registerSummaryHeading(el: HTMLElement | null): void {
    this.summaryHeadingEl = el
  }

  setStepNavigator(fn: StepNavigator | null): void {
    this.stepNavigator = fn
  }

  /** 注册字段锚点，返回注销函数（组件卸载 / 列表项删除时调用） */
  registerAnchor(anchor: FieldAnchor): () => void {
    this.anchors.set(anchor.key, anchor)
    return () => {
      // 只有当前注册的还是同一个锚点时才删，避免重注册竞态
      if (this.anchors.get(anchor.key) === anchor) this.anchors.delete(anchor.key)
    }
  }

  unregisterAnchor(key: string): void {
    this.anchors.delete(key)
  }

  getAnchor(key: string): FieldAnchor | undefined {
    return this.anchors.get(key)
  }

  openSummary(): void {
    this.summaryOpen.value = true
  }

  closeSummary(): void {
    this.summaryOpen.value = false
  }

  setPendingCount(n: number): void {
    this.pendingCount.value = Math.max(0, n)
  }

  /** 新一轮提交时重置导航游标（但不清问题，问题由控制器发布） */
  resetCursor(): void {
    this.activeIssueId.value = null
    this.activeFieldKey.value = null
    this.removedCursorIndex = null
  }

  /**
   * 发布新的问题列表。列表变化（修好一项、图注重排、条件变化）时，
   * 维护「被定位问题消失」的游标记忆，保证随后的「下一项」不错位。
   */
  publish(next: Issue[]): void {
    const old = this.issues.value
    const activeId = this.activeIssueId.value
    if (activeId && !next.some((i) => i.id === activeId)) {
      const oldIdx = old.findIndex((i) => i.id === activeId)
      this.removedCursorIndex = oldIdx >= 0 ? oldIdx : 0
    }
    this.issues.value = next
  }

  /** 该字段当前是否有未解决问题（模板里绑定 aria-invalid / 错误文案） */
  isFieldInvalid(fieldKey: string): boolean {
    return this.issues.value.some((i) => i.fieldKey === fieldKey)
  }

  fieldIssues(fieldKey: string): Issue[] {
    return this.issues.value.filter((i) => i.fieldKey === fieldKey)
  }

  /** 把焦点放到摘要标题上（提交出错后调用） */
  focusSummary(): void {
    const el = this.summaryHeadingEl
    if (el) {
      el.focus({ preventScroll: true })
      el.scrollIntoView({ block: 'start', behavior: 'auto' })
    }
  }

  private findDefaultElement(fieldKey: string): HTMLElement | null {
    const root = this.rootEl ?? document
    // 属性选择器带引号，key 里的冒号 / uid 都安全
    const selector = `[data-field-key="${fieldKey.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"]`
    return root.querySelector<HTMLElement>(selector)
  }

  private flash(el: HTMLElement): void {
    el.classList.remove(FLASH_CLASS)
    // 强制重排以重启动画
    void (el as HTMLElement & { offsetWidth?: number }).offsetWidth
    el.classList.add(FLASH_CLASS)
    window.setTimeout(() => el.classList.remove(FLASH_CLASS), FLASH_MS)
  }

  /**
   * 定位一条问题：切步骤 → 展开折叠区 → 等 DOM → 聚焦控件 → 滚动 + 高亮。
   * 全程不触碰正在进行的输入；只有用户显式触发（点摘要 / 下一项）才会移动焦点。
   */
  async locate(issueOrId: Issue | string): Promise<LocateResult> {
    const issue =
      typeof issueOrId === 'string'
        ? this.issues.value.find((i) => i.id === issueOrId)
        : issueOrId
    if (!issue) return { ok: false, reason: 'not-found' }

    this.activeIssueId.value = issue.id
    this.activeFieldKey.value = issue.fieldKey
    this.removedCursorIndex = null
    this.summaryOpen.value = true

    // 1) 回到对应步骤（向导表单注册；单页表单为空操作）
    try {
      await this.stepNavigator?.(issue)
    } catch {
      /* 步骤切换失败仍尝试定位 */
    }

    const anchor = this.anchors.get(issue.fieldKey)

    // 2) 展开藏起来的折叠区域
    try {
      await anchor?.reveal?.()
    } catch {
      /* reveal 失败继续尝试聚焦 */
    }

    // 3) 等待 Vue 渲染 + 一帧，确保 v-if / 折叠动画后的控件可聚焦
    await nextTick()
    await raf()
    await nextTick()

    // 4) 聚焦实际控件
    let el: HTMLElement | null | undefined = null
    try {
      el = anchor?.focus?.() ?? this.findDefaultElement(issue.fieldKey)
    } catch {
      el = this.findDefaultElement(issue.fieldKey)
    }

    if (!el) return { ok: false, reason: anchor ? 'focus-failed' : 'no-anchor' }

    el.focus({ preventScroll: true })
    // 滚动到视口中央（jsdom / 不支持时静默）
    try {
      el.scrollIntoView({ block: 'center', behavior: 'smooth' })
    } catch {
      /* noop */
    }
    this.flash(el)
    return { ok: true, element: el }
  }

  /** 按当前游标相对移动（-1 上一项 / +1 下一项） */
  async goRelative(delta: -1 | 1): Promise<LocateResult> {
    const list = this.issues.value
    if (list.length === 0) return { ok: false, reason: 'not-found' }
    let idx = this.cursorIndex.value
    if (idx < 0) idx = delta > 0 ? -1 : list.length
    const target = idx + delta
    if (target < 0 || target >= list.length) return { ok: false, reason: 'not-found' }
    return this.locate(list[target])
  }

  /** 字段旁的「下一项」：定位该字段当前问题之后的第一条；
   *  若该字段的问题已修好消失，则定位旧游标之后的第一条
   *  （删除发生后，后继项正好落在 removedCursorIndex 这个新下标上）。 */
  async goNextForField(fieldKey: string): Promise<LocateResult> {
    const list = this.issues.value
    const here = list.findIndex((i) => i.fieldKey === fieldKey)
    if (here !== -1) {
      if (here + 1 < list.length) return this.locate(list[here + 1])
      return { ok: false, reason: 'not-found' }
    }
    const idx = this.removedCursorIndex ?? 0
    if (idx < list.length) return this.locate(list[idx])
    return { ok: false, reason: 'not-found' }
  }
}

/** 每个表单组件调用一次，得到独立 hub 实例 */
export function createErrorHub(): ErrorHub {
  return new ErrorHub()
}

export type { Ref }
