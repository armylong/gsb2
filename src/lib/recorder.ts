import { shallowRef, triggerRef, type Ref } from 'vue'
import type {
  ClickMark,
  InputKind,
  Invocation,
  LayerId,
  OperationRecord,
  PathNode,
  PhaseName,
} from '../types'

/** 取元素上声明的层；独立组件内部节点返回 component-internal */
export function layerOf(el: Element | null): LayerId | 'component-internal' | null {
  if (!el) return null
  const layer = el.getAttribute('data-layer')
  if (layer) return layer as LayerId
  if (el.hasAttribute('data-internal')) return 'component-internal'
  return null
}

/** 给一个元素生成可读名字 */
export function describeElement(el: Element): string {
  const tag = el.tagName.toLowerCase()
  const name = el.getAttribute('data-name')
  const internal = el.getAttribute('data-internal')
  if (name) return `${name}（<${tag}>）`
  if (internal) return `${internal}（<${tag}>）`
  const cls = el.getAttribute('class')
  return cls ? `<${tag} class="${cls.split(' ')[0]}">` : `<${tag}>`
}

function describePathNode(el: Element): string {
  return describeElement(el)
}

function isInteractive(el: Element | null): boolean {
  if (!el) return false
  const tag = el.tagName
  return tag === 'BUTTON' || tag === 'A' || el.getAttribute('role') === 'button'
}

export class EventRecorder {
  readonly paneId: string
  // shallowRef：记录内部靠 push / 改字段累积，每次变更后手动 triggerRef 触发渲染
  readonly records = shallowRef<OperationRecord[]>([])
  readonly marks = shallowRef<ClickMark[]>([])

  private paneRoot: Ref<HTMLElement | null>
  private stageRef: Ref<HTMLElement | null>
  private seq = 0
  private invocationSeq = 0
  private businessSeq = 0
  private openOpId: number | null = null
  private pendingFinalize: number | null = null

  constructor(paneId: string, paneRoot: Ref<HTMLElement | null>, stageRef: Ref<HTMLElement | null>) {
    this.paneId = paneId
    this.paneRoot = paneRoot
    this.stageRef = stageRef

    this.onPointerDown = this.onPointerDown.bind(this)
    this.onKeyDown = this.onKeyDown.bind(this)
    this.onClickCapture = this.onClickCapture.bind(this)
    this.onClickBubble = this.onClickBubble.bind(this)
    this.onHashChange = this.onHashChange.bind(this)

    window.addEventListener('pointerdown', this.onPointerDown, true)
    window.addEventListener('keydown', this.onKeyDown, true)
    // 内部跟踪监听最先注册（构造早于层绑定），保证操作在任何配置监听前建档
    window.addEventListener('click', this.onClickCapture, true)
    window.addEventListener('click', this.onClickBubble, false)
    window.addEventListener('hashchange', this.onHashChange)
  }

  destroy(): void {
    window.removeEventListener('pointerdown', this.onPointerDown, true)
    window.removeEventListener('keydown', this.onKeyDown, true)
    window.removeEventListener('click', this.onClickCapture, true)
    window.removeEventListener('click', this.onClickBubble, false)
    window.removeEventListener('hashchange', this.onHashChange)
    if (this.pendingFinalize !== null) window.clearTimeout(this.pendingFinalize)
  }

  private inPane(target: EventTarget | null): boolean {
    // 严格归属：window/document 上的监听两台都会收到，必须确认事件落在本台子树里
    if (!(target instanceof Element) || !this.paneRoot.value) return false
    const pane = target.closest('[data-pane]')
    if (pane) return pane.getAttribute('data-pane') === this.paneId
    return this.paneRoot.value.contains(target)
  }

  /** 纯界面控制按钮（移走/重演/锁定等）不纳入事件教学记录 */
  private isIgnored(target: EventTarget | null): boolean {
    return target instanceof Element && target.closest('[data-ui]') !== null
  }

  private stagePoint(e: PointerEvent | MouseEvent): { x: number; y: number } | null {
    const stage = this.stageRef.value
    if (!stage) return null
    const rect = stage.getBoundingClientRect()
    return { x: Math.round(e.clientX - rect.left), y: Math.round(e.clientY - rect.top) }
  }

  private bump(): void {
    triggerRef(this.records)
    triggerRef(this.marks)
  }

  private onPointerDown(e: PointerEvent): void {
    if (!this.inPane(e.target) || this.isIgnored(e.target)) return
    if (this.openOpId !== null) this.finalize(this.openOpId, false)
    const isReplay = e.isTrusted === false
    this.begin(e, isReplay ? 'replay-pointer' : 'pointer')
  }

  private onKeyDown(e: KeyboardEvent): void {
    if (!this.inPane(e.target) || this.isIgnored(e.target)) return
    if (e.key !== 'Enter' && e.key !== ' ') return
    if (!isInteractive(e.target instanceof Element ? e.target : null)) return
    // 前一个操作还没异步收尾则立即收尾，给键盘操作让位；keydown 即建档，
    // 紧随其后的 click 因 openOpId 非空而被识别为同一操作，不会重建档
    if (this.openOpId !== null) this.finalize(this.openOpId, false)
    this.begin(e, 'keyboard')
  }

  private onClickCapture(e: MouseEvent): void {
    if (!this.inPane(e.target) || this.isIgnored(e.target)) return

    // 已存在打开的操作：当前 click 属于它（键盘激活伴随的 click），只做类型纠正，不重建档
    if (this.openOpId !== null) {
      const record = this.records.value.find((r) => r.id === this.openOpId)
      if (record && record.kind === 'pointer' && e.detail === 0) {
        record.kind = 'keyboard'
        record.x = null
        record.y = null
        this.bump()
      }
      return
    }

    // 没有打开的操作：正常建档。区分重演合成 click 与普通点击
    const replayKind = (e as ClickEventWithReplay).__replayKind
    const kind: InputKind = replayKind ?? 'pointer'
    this.begin(e, kind)
  }

  /**
   * 供层监听写入调用。返回当前事件所属操作的 id：
   * 优先复用已经打开的操作（pointerdown/keydown/click 捕获建档）；
   * 仅在没有打开操作时才惰性建档。使同一次 click 的所有层监听
   * （无论注册先后、捕获还是冒泡）都写入同一条记录。
   */
  ensureOpFor(e: Event): number {
    // 严格台归属：本台的层监听只会拿到本台子树里的事件，双保险过滤
    if (!this.inPane(e.target) || this.isIgnored(e.target)) return -1
    if (this.openOpId !== null) {
      ;(e as EventWithOp).__opId = this.openOpId
      return this.openOpId
    }
    const tagged = e as EventWithOp
    if (typeof tagged.__opId === 'number') return tagged.__opId
    const replayKind = (e as ClickEventWithReplay).__replayKind
    this.begin(e, replayKind ?? 'pointer')
    return this.openOpId ?? -1
  }

  private onClickBubble(e: MouseEvent): void {
    if (!this.inPane(e.target) || this.isIgnored(e.target)) return
    const opId = this.openOpId
    if (opId === null) return
    // 默认动作（锚点导航）在派发结束后发生；推迟一个任务，先等 hashchange
    const prevented = e.defaultPrevented
    this.pendingFinalize = window.setTimeout(() => {
      this.finalize(opId, prevented)
    }, 0)
  }

  private onHashChange(e: HashChangeEvent): void {
    // 只认本台产生的 hash（href 生成时带了 paneId 前缀）
    if (!e.newURL.includes(`#${this.paneId}-`)) return
    // 找到本台最近一次还没确认导航结果的链接操作
    const record = [...this.records.value].reverse().find((r) => {
      return r.defaultNavUrl === null && r.targetLabel.includes('链接')
    })
    if (!record) return
    record.defaultNavHappened = true
    record.defaultNavUrl = e.newURL
    this.bump()
  }

  private begin(e: Event, kind: InputKind): void {
    if (this.openOpId !== null) this.finalize(this.openOpId, false)
    this.seq += 1
    this.invocationSeq = 0
    this.businessSeq = 0
    const id = this.seq
    this.openOpId = id
    ;(e as EventWithOp).__opId = id

    const target = e.target as Element
    const path = this.buildPath(target)
    const deepest = path[path.length - 1]
    const hasPoint =
      e instanceof MouseEvent && Number.isFinite(e.clientX) && Number.isFinite(e.clientY)
    const point = hasPoint && e instanceof MouseEvent ? this.stagePoint(e) : null

    const record: OperationRecord = {
      id,
      kind,
      at: Date.now(),
      targetLabel: describeElement(target),
      innerPart: deepest?.label ?? describeElement(target),
      x: point?.x ?? null,
      y: point?.y ?? null,
      path,
      invocations: [],
      business: [],
      defaultNavHappened: false,
      defaultNavPrevented: false,
      defaultNavUrl: null,
      stoppedAtOrder: null,
      stoppedBy: null,
      replaySelector: this.buildSelector(target),
      isReplay: kind.startsWith('replay'),    }
    this.records.value = [record, ...this.records.value].slice(0, 30)

    if (point) {
      this.marks.value = [
        ...this.marks.value,
        { opId: id, x: point.x, y: point.y, kind },
      ].slice(-12)
    }
    this.bump()
  }

  private finalize(opId: number, prevented: boolean): void {
    if (this.openOpId === opId) this.openOpId = null
    if (this.pendingFinalize !== null) {
      window.clearTimeout(this.pendingFinalize)
      this.pendingFinalize = null
    }
    const record = this.records.value.find((r) => r.id === opId)
    if (!record) return
    record.defaultNavPrevented = prevented && record.targetLabel.includes('链接')
    this.bump()
  }

  private buildPath(target: Element): PathNode[] {
    const root = this.paneRoot.value
    const nodes: PathNode[] = [
      { label: 'window', layer: 'window', isTarget: false },
      { label: 'document', layer: 'document', isTarget: false },
    ]
    const chain: Element[] = []
    let cur: Element | null = target
    while (cur && cur !== root) {
      chain.unshift(cur)
      cur = cur.parentElement
    }
    for (const el of chain) {
      nodes.push({
        label: describePathNode(el),
        layer: layerOf(el),
        isTarget: el === target,
      })
    }
    return nodes
  }

  private buildSelector(target: Element): string {
    // 重演锚定最近的 data-name 元素（按钮/链接/卡片本身）。
    // 点到内部 span 时，记录仍保留真实 target；重演则激活它所属的命名控件，
    // 避免 :nth-of-type 路径误匹配到页面其他同名标签
    const named = target.closest('[data-name]')
    if (named && this.paneRoot.value?.contains(named)) {
      return `[data-pane="${this.paneId}"] [data-name="${named.getAttribute('data-name')}"]`
    }
    return this.cssPath(target)
  }

  private cssPath(target: Element): string {
    const root = this.paneRoot.value
    const parts: string[] = []
    let cur: Element | null = target
    while (cur && cur !== root) {
      const tag = cur.tagName.toLowerCase()
      const sameTag = cur.parentElement
        ? Array.from(cur.parentElement.children).filter((c) => c.tagName === cur!.tagName)
        : [cur]
      const idx = sameTag.indexOf(cur) + 1
      parts.unshift(`${tag}:nth-of-type(${idx})`)
      cur = cur.parentElement
    }
    return `[data-pane="${this.paneId}"] ${parts.join(' > ')}`
  }

  /** 当前打开的操作号（供组件内部监听关联使用） */
  currentOpId(): number | null {
    return this.openOpId
  }

  /** 取下一个监听序号（配置层原生监听在触发时先取号） */
  nextOrder(): number {
    this.invocationSeq += 1
    return this.invocationSeq
  }

  /** 入列一条已带序号的监听记录（不再重复取号） */
  pushInvocation(invocation: Omit<Invocation, 'order'> & { order?: number }, opIdOverride?: number): void {
    const opId = opIdOverride ?? this.openOpId
    const record = opId !== null ? this.records.value.find((r) => r.id === opId) : undefined
    if (!record) return
    const order = invocation.order ?? this.nextOrder()
    record.invocations.push({ ...invocation, order })
    this.bump()
  }

  pushEmit(currentTarget: string, note: string): void {
    this.pushInvocation({
      layer: 'component-internal',
      currentTarget,
      phase: 'bubble',
      kind: 'vue-emit',
      note,
    })
  }

  pushBusiness(label: string, detail: string): void {
    const opId = this.openOpId
    const record = opId !== null ? this.records.value.find((r) => r.id === opId) : undefined
    if (!record) return
    this.businessSeq += 1
    record.business.push({ label, detail, at: this.businessSeq })
    this.bump()
  }

  markStopped(order: number): void {
    const opId = this.openOpId
    const record = opId !== null ? this.records.value.find((r) => r.id === opId) : undefined
    if (record && record.stoppedAtOrder === null) {
      record.stoppedAtOrder = order
      record.stoppedBy = 'layer'
      this.bump()
    }
  }

  /** 组件内部 / 业务处理里的 stopPropagation（无配置层 order，用最后一次调用号） */
  markInternalStop(): void {
    const opId = this.openOpId
    const record = opId !== null ? this.records.value.find((r) => r.id === opId) : undefined
    if (record && record.stoppedAtOrder === null) {
      record.stoppedAtOrder = this.invocationSeq
      record.stoppedBy = 'internal'
      this.bump()
    }
  }

  clearRecords(): void {
    this.records.value = []
    this.marks.value = []
    this.seq = 0
    this.openOpId = null
  }

  get lastSelector(): string | null {
    return this.records.value[0]?.replaySelector ?? null
  }}

interface ClickEventWithReplay extends MouseEvent {
  __replayKind?: InputKind
}

interface EventWithOp extends Event {
  __opId?: number
}

/** 重演时给合成 click 打上来源标记，供 window 捕获监听识别 */
export function tagReplayEvent(e: MouseEvent, kind: InputKind): void {
  ;(e as ClickEventWithReplay).__replayKind = kind
}

export function phaseOf(e: Event, currentTarget: EventTarget | null): PhaseName {
  if (e.eventPhase === Event.CAPTURING_PHASE) return 'capture'
  if (e.target === currentTarget) return 'target'
  return 'bubble'
}
