import { nextTick, ref } from 'vue'
import { AsyncGate } from './AsyncGate'
import type { ErrorHub } from './ErrorHub'
import type { Issue } from './types'

/** 异步检查根据原始结果 + 当前状态派生出的问题草稿 */
export interface IssueDraft {
  fieldKey: string
  ruleId: string
  message: string
  location?: string
  step?: number
  order?: number
}

/**
 * 一条异步检查规格：
 * - run 只负责拿到（延迟的）原始结果；
 * - toIssue 用「最新状态」把结果翻译成问题文案。
 *   这样图注交换顺序 / 条件变化后，即使检查结果早已返回，
 *   摘要里的「图注 N」、位置、排序也会按眼下的数据重新派生。
 */
export interface AsyncTaskSpec<S = unknown, R = unknown> {
  /** 稳定问题 id，例如 `wizard.caption.cap_3.text:proof` */
  issueId: string
  /** 异步车道；默认等于 issueId。同一车道的旧结果会被新结果/编辑作废 */
  lane?: string
  /** 依赖的字段稳定 key；这些字段一改动，在途旧结果立即作废并重跑 */
  deps: string[]
  run: () => Promise<R>
  /** 由原始结果 + 当前状态生成问题；返回 null 表示当前无问题 */
  toIssue: (result: R, state: S) => IssueDraft | null
}

export interface FormErrorControllerOptions<S> {
  hub: ErrorHub
  /** 读取当前表单状态（通常传 () => form） */
  getState: () => S
  /** 同步校验：每次提交 / 每次编辑后全量重算，返回带稳定 id 的问题 */
  validate: (state: S) => Issue[]
  /** 根据当前状态构造本轮要跑的异步检查（图注逐条、编号查重等） */
  buildAsyncTasks?: (state: S) => AsyncTaskSpec<S, unknown>[]
  /** 编辑后异步重跑的防抖毫秒 */
  rerunDebounceMs?: number
}

/**
 * FormErrorController —— 把「校验规则 + 延迟异步检查 + ErrorHub 导航」
 * 粘起来的通用编排器。两张示例表单都只用它，业务规则全部在表单模块里。
 *
 * 防旧结果覆盖的三层保险：
 *  1. session：每次重新提交 +1，上一轮所有异步结果直接丢弃；
 *  2. AsyncGate 车道 token：同一检查重复发起 / 字段编辑都会刷新车道；
 *  3. 字段编辑时立即移除该车道已提交的旧问题与结果，并重算同步规则，
 *     所以旧错误不可能在用户改完之后「盖回来」；
 *  而没有被改动的其他车道（同一轮仍适用的错误）正常保留。
 */
export class FormErrorController<S> {
  readonly submitted = ref(false)
  /** 最近一次提交的整批异步检查是否还在跑（摘要里显示「检查中」） */
  readonly checking = ref(false)
  /** 一次提交后所有检查都通过 → 成功态 */
  readonly success = ref(false)

  private readonly hub: ErrorHub
  private readonly getState: () => S
  private readonly validateFn: (state: S) => Issue[]
  private readonly buildAsyncTasksFn?: (state: S) => AsyncTaskSpec<S, unknown>[]
  private readonly debounceMs: number

  private readonly gate = new AsyncGate()
  private syncIssues: Issue[] = []
  /** issueId -> 已提交的问题（展示文案可能随状态重新派生） */
  private asyncIssues = new Map<string, Issue>()
  /** issueId -> 最近一次有效的异步原始结果 */
  private asyncResults = new Map<string, unknown>()
  /** issueId -> 最新规格（用于用当前状态重派生文案） */
  private specsById = new Map<string, AsyncTaskSpec<S, unknown>>()
  private session = 0
  private inflight = 0
  private rerunTimer: ReturnType<typeof setTimeout> | null = null
  /** 本轮提交已经发起过的异步 issueId（用于结构新增时只跑新条目） */
  private launchedIds = new Set<string>()

  constructor(options: FormErrorControllerOptions<S>) {
    this.hub = options.hub
    this.getState = options.getState
    this.validateFn = options.validate
    this.buildAsyncTasksFn = options.buildAsyncTasks
    this.debounceMs = options.rerunDebounceMs ?? 400
  }

  /** 用最新状态把所有异步结果重新翻译成问题，再合并同步问题发布 */
  private publish(): void {
    const state = this.getState()
    for (const [id, result] of this.asyncResults) {
      const spec = this.specsById.get(id)
      if (!spec) continue
      let draft: IssueDraft | null = null
      try {
        draft = spec.toIssue(result, state)
      } catch {
        draft = null
      }
      if (draft) {
        this.asyncIssues.set(id, { ...draft, id, source: 'async' })
      } else {
        this.asyncIssues.delete(id)
      }
    }
    const all: Issue[] = [...this.syncIssues, ...this.asyncIssues.values()]
    all.sort((a, b) => (a.order ?? 1000) - (b.order ?? 1000) || a.id.localeCompare(b.id))
    this.hub.publish(all)
  }

  private rememberSpecs(specs: AsyncTaskSpec<S, unknown>[]): void {
    for (const spec of specs) this.specsById.set(spec.issueId, spec)
  }

  private setInflight(delta: number): void {
    this.inflight = Math.max(0, this.inflight + delta)
    this.hub.setPendingCount(this.inflight)
    this.checking.value = this.inflight > 0
  }

  /** 运行一条异步任务；任何过期结果都不会写入 */
  private async runTask(spec: AsyncTaskSpec<S, unknown>, session: number): Promise<void> {
    const lane = spec.lane ?? spec.issueId
    const token = this.gate.invalidate(lane)
    this.launchedIds.add(spec.issueId)
    this.setInflight(1)
    let result: unknown = null
    let failed = false
    try {
      result = await spec.run()
    } catch {
      failed = true
    } finally {
      this.setInflight(-1)
    }

    // 新一轮提交 / 车道被编辑或重跑刷新 → 旧结果作废
    if (session !== this.session) return
    if (!this.gate.isCurrent(lane, token)) return
    if (failed) return

    this.asyncResults.set(spec.issueId, result)
    this.publish()
    this.maybeSucceed()
  }

  /** 提交演练：全量同步校验 + 发起全部异步检查，然后把焦点送回摘要 */
  async submit(): Promise<void> {
    if (this.rerunTimer) {
      clearTimeout(this.rerunTimer)
      this.rerunTimer = null
    }
    this.session += 1
    const session = this.session
    this.gate.reset()
    this.launchedIds.clear()
    this.asyncIssues.clear()
    this.asyncResults.clear()
    this.specsById.clear()
    this.success.value = false
    this.submitted.value = true

    this.syncIssues = this.validateFn(this.getState())
    this.publish()

    this.hub.resetCursor()
    this.hub.openSummary()
    await nextTick()
    this.hub.focusSummary()

    const tasks = this.buildAsyncTasksFn?.(this.getState()) ?? []
    this.rememberSpecs(tasks)
    if (tasks.length === 0) {
      this.checking.value = false
      this.maybeSucceed()
      return
    }

    await Promise.allSettled(tasks.map((t) => this.runTask(t, session)))
    this.maybeSucceed()
  }

  private maybeSucceed(): void {
    if (this.session === 0) return
    if (this.syncIssues.length === 0 && this.asyncIssues.size === 0 && this.inflight === 0) {
      this.success.value = true
      this.hub.closeSummary()
    }
  }

  /**
   * 字段输入（控件的 @input / @change 调用）。
   * 提交过之后才做实时联动：立即重算同步规则、作废依赖该字段的异步车道，
   * 防抖重跑受影响的异步检查。打字本身绝不移动焦点（焦点由浏览器保留）。
   */
  notifyChange(fieldKey: string): void {
    if (!this.submitted.value) return
    if (this.success.value) this.success.value = false

    // 同步规则随当前值立即更新（条件必填、两项数值的联合判断都在这里反映）
    this.syncIssues = this.validateFn(this.getState())

    const specs = this.buildAsyncTasksFn?.(this.getState()) ?? []
    this.rememberSpecs(specs)
    const affected = specs.filter((s) => s.deps.includes(fieldKey))

    // 无论有没有异步车道，都先发布一次：异步文案会按最新状态重派生
    this.publish()

    if (affected.length === 0) return

    const affectedIds = new Set<string>()
    for (const spec of affected) {
      affectedIds.add(spec.issueId)
      const lane = spec.lane ?? spec.issueId
      // 让在途旧结果立刻过期，并先撤下基于旧值的旧结果/旧错误
      this.gate.invalidate(lane)
      this.asyncResults.delete(spec.issueId)
      this.asyncIssues.delete(spec.issueId)
    }
    this.publish()

    if (this.rerunTimer) clearTimeout(this.rerunTimer)
    this.rerunTimer = setTimeout(() => {
      this.rerunTimer = null
      const latest = this.buildAsyncTasksFn?.(this.getState()) ?? []
      this.rememberSpecs(latest)
      const session = this.session
      for (const spec of latest.filter((s) => affectedIds.has(s.issueId))) {
        void this.runTask(spec, session)
      }
    }, this.debounceMs)
  }

  /**
   * 列表结构变化（图注增加 / 删除 / 交换顺序）。
   * 身份基于 uid：重排不改变任何 issueId，只重新派生文案与排序；
   * 删除则剪掉对应问题、结果与在途任务；新增条目只为新车道发起检查。
   */
  notifyStructureChange(): void {
    if (!this.submitted.value) return
    this.syncIssues = this.validateFn(this.getState())

    const specs = this.buildAsyncTasksFn?.(this.getState()) ?? []
    this.rememberSpecs(specs)
    const currentIds = new Set(specs.map((s) => s.issueId))

    // 删掉已不存在条目（如图注被移除）遗留的结果/问题，并作废其在途结果
    for (const id of [...this.asyncResults.keys()]) {
      if (!currentIds.has(id)) {
        this.asyncResults.delete(id)
        this.asyncIssues.delete(id)
        this.gate.invalidate(id)
      }
    }
    this.publish()

    const newIds = specs
      .filter((s) => !this.launchedIds.has(s.issueId))
      .map((s) => s.issueId)
    if (newIds.length === 0) return

    if (this.rerunTimer) clearTimeout(this.rerunTimer)
    this.rerunTimer = setTimeout(() => {
      this.rerunTimer = null
      const latest = this.buildAsyncTasksFn?.(this.getState()) ?? []
      this.rememberSpecs(latest)
      const session = this.session
      for (const spec of latest.filter((s) => newIds.includes(s.issueId))) {
        void this.runTask(spec, session)
      }
    }, this.debounceMs)
  }

  /** 重置整张表单（回到示例草稿 / 空白） */
  reset(): void {
    if (this.rerunTimer) {
      clearTimeout(this.rerunTimer)
      this.rerunTimer = null
    }
    this.session += 1
    this.gate.reset()
    this.launchedIds.clear()
    this.syncIssues = []
    this.asyncIssues.clear()
    this.asyncResults.clear()
    this.specsById.clear()
    this.submitted.value = false
    this.success.value = false
    this.checking.value = false
    this.hub.setPendingCount(0)
    this.hub.publish([])
    this.hub.closeSummary()
    this.hub.resetCursor()
  }
}
