import { reactive, ref } from 'vue'
import type { Toast, ToastAction, ToastHandle, ToastOptions, ToastPatch } from './types'

/** 同时可见的提示条数上限,超出的排队 */
export const MAX_VISIBLE = 3
/** 普通提示的默认时长 */
const DEFAULT_DURATION = 4000
/** 操作成功后的默认时长 */
const SUCCESS_DURATION = 2500
/** 同 key 普通提示的合并时间窗 */
const MERGE_WINDOW = 3000

let seq = 0
const nextId = () => `toast-${++seq}`

interface TimerEntry {
  handle: ReturnType<typeof setTimeout>
  startedAt: number
}

const timers = new Map<string, TimerEntry>()

function createStore() {
  /** 当前可见的提示(pinned 错误可能让数量暂时超过上限) */
  const visible = reactive<Toast[]>([])
  /** 排队等待展示的提示 */
  const queue = reactive<Toast[]>([])

  /** 读屏播报:seq 变化才更新,合并计数不触发,避免一遍遍读同一句 */
  const politeAnnouncement = ref({ seq: 0, text: '' })
  const assertiveAnnouncement = ref({ seq: 0, text: '' })

  const announce = (kind: Toast['kind'], text: string) => {
    if (kind === 'error') {
      assertiveAnnouncement.value = { seq: assertiveAnnouncement.value.seq + 1, text }
    } else {
      politeAnnouncement.value = { seq: politeAnnouncement.value.seq + 1, text }
    }
  }

  // ---------- 计时:基于 remaining 的可暂停模型 ----------

  const clearTimer = (id: string) => {
    const t = timers.get(id)
    if (t) {
      clearTimeout(t.handle)
      timers.delete(id)
    }
  }

  const startTimer = (toast: Toast) => {
    clearTimer(toast.id)
    if (!Number.isFinite(toast.remaining) || toast.remaining <= 0 || toast.paused) return
    timers.set(toast.id, {
      startedAt: Date.now(),
      handle: setTimeout(() => expire(toast.id), toast.remaining),
    })
  }

  const pauseTimer = (toast: Toast) => {
    const t = timers.get(toast.id)
    if (t) {
      clearTimeout(t.handle)
      timers.delete(toast.id)
      toast.remaining = Math.max(0, toast.remaining - (Date.now() - t.startedAt))
    }
  }

  const expire = (id: string) => {
    const toast = visible.find((t) => t.id === id)
    if (!toast) return
    // 正在看的一条不忽然撤掉:等它不再暂停后由暂停/恢复逻辑重新计时
    if (toast.paused) return
    remove(id)
  }

  // ---------- 队列与可见位 ----------

  const promote = () => {
    while (queue.length > 0 && visible.length < MAX_VISIBLE) {
      const next = queue.shift()!
      visible.push(next)
      startTimer(next)
    }
  }

  /** 为 pinned 错误腾出一个可见位:把一条没人盯着的普通提示塞回队列 */
  const makeRoomForPinned = () => {
    if (visible.length < MAX_VISIBLE) return
    const idx = visible.findIndex((t) => !t.pinned && !t.paused)
    if (idx === -1) return // 都正被盯着,允许暂时超出上限,不把任何人正看的提示换下去
    const [evicted] = visible.splice(idx, 1)
    pauseTimer(evicted)
    queue.unshift(evicted)
  }

  const admit = (toast: Toast) => {
    if (toast.pinned) {
      makeRoomForPinned()
      visible.push(toast) // pinned 不自动关闭,无需计时
    } else if (visible.length < MAX_VISIBLE) {
      visible.push(toast)
      startTimer(toast)
    } else {
      queue.push(toast)
    }
  }

  // ---------- 对外 API ----------

  const notify = (opts: ToastOptions): ToastHandle => {
    const now = Date.now()
    const kind = opts.kind ?? 'info'

    // 同类短时间重复的普通提醒:合并并显示次数。只有普通提示(info/success)参与合并,
    // 等待中的操作和错误永远各自独立,两笔不同操作不会被合成一条。
    if (opts.dedupeKey && (kind === 'info' || kind === 'success')) {
      const existing = [...visible, ...queue].find(
        (t) => t.dedupeKey === opts.dedupeKey && now - t.bumpedAt < MERGE_WINDOW,
      )
      if (existing) {
        existing.count += 1
        existing.bumpedAt = now
        existing.remaining = existing.duration // 重置倒计时
        startTimer(existing)
        // 注意:不重新播报,避免读屏重复读同一句
        return handleOf(existing)
      }
    }

    const duration =
      opts.duration ?? (kind === 'error' || kind === 'pending' ? Infinity : DEFAULT_DURATION)
    const toast: Toast = {
      id: nextId(),
      kind,
      title: opts.title,
      body: opts.body,
      dedupeKey: opts.dedupeKey,
      count: 1,
      createdAt: now,
      bumpedAt: now,
      duration,
      remaining: duration,
      paused: false,
      pinned: kind === 'error',
      busy: false,
      attempt: 0,
      actions: opts.actions,
      abort: new AbortController(),
    }
    admit(toast)
    announce(kind, `${opts.title}${opts.body ? `,${opts.body}` : ''}`)
    return handleOf(toast)
  }

  const update = (id: string, patch: ToastPatch) => {
    const toast = [...visible, ...queue].find((t) => t.id === id)
    if (!toast) return // 已被关掉:晚到的结果直接丢弃,不会顶掉任何新提示
    if (patch.title !== undefined) toast.title = patch.title
    if (patch.body !== undefined) toast.body = patch.body
    if (patch.actions !== undefined) toast.actions = patch.actions
    if (patch.kind !== undefined && patch.kind !== toast.kind) {
      toast.kind = patch.kind
      if (patch.kind === 'error') {
        // 等待中 -> 失败:原地变成需要确认的错误,常驻可见位
        toast.pinned = true
        toast.duration = Infinity
        toast.remaining = Infinity
        clearTimer(toast.id)
        const inQueue = queue.indexOf(toast)
        if (inQueue !== -1) {
          queue.splice(inQueue, 1)
          admit(toast)
        } else {
          makeRoomForPinned()
        }
        announce('error', `${toast.title}${toast.body ? `,${toast.body}` : ''}`)
      } else {
        // 等待中 -> 完成:重新获得一段有限的展示时间
        toast.pinned = false
        toast.duration = patch.duration ?? SUCCESS_DURATION
        toast.remaining = toast.duration
        startTimer(toast)
        announce(patch.kind, toast.title)
      }
    } else if (patch.duration !== undefined) {
      toast.duration = patch.duration
      toast.remaining = patch.duration
      startTimer(toast)
    }
  }

  const remove = (id: string) => {
    const toast = [...visible, ...queue].find((t) => t.id === id)
    if (!toast) return
    clearTimer(id)
    // 只取消这条提示自己的操作,同组其他操作互不影响
    toast.abort.abort()
    const vi = visible.indexOf(toast)
    if (vi !== -1) visible.splice(vi, 1)
    const qi = queue.indexOf(toast)
    if (qi !== -1) queue.splice(qi, 1)
    promote()
  }

  const handleOf = (toast: Toast): ToastHandle => ({
    id: toast.id,
    update: (patch) => update(toast.id, patch),
    dismiss: () => remove(toast.id),
  })

  // ---------- 暂停/恢复:悬停、聚焦、标签页切换 ----------

  const pause = (id: string) => {
    const toast = visible.find((t) => t.id === id)
    if (!toast || toast.paused) return
    toast.paused = true
    pauseTimer(toast)
  }

  const resume = (id: string) => {
    const toast = visible.find((t) => t.id === id)
    if (!toast || !toast.paused || document.hidden) return
    toast.paused = false
    startTimer(toast)
  }

  /** 标签页切走:全部暂停并记下剩余时间;切回来接着算。pinned 错误本来就不计时,不会消失 */
  const onVisibilityChange = () => {
    if (document.hidden) {
      for (const t of visible) {
        if (!t.paused) {
          t.paused = true
          pauseTimer(t)
          t.paused = false // 保留“非用户暂停”状态,恢复时统一处理
          hiddenPaused.add(t.id)
        }
      }
    } else {
      for (const id of hiddenPaused) {
        const toast = visible.find((t) => t.id === id)
        if (toast && !toast.paused) startTimer(toast)
      }
      hiddenPaused.clear()
    }
  }
  const hiddenPaused = new Set<string>()

  // ---------- 动作:撤销 / 重试,防重复触发与晚回覆盖 ----------

  const runAction = async (toast: Toast, action: ToastAction) => {
    if (toast.busy) return // 操作期间防止重复触发
    toast.busy = true
    const attempt = ++toast.attempt
    try {
      await action.run({ signal: toast.abort.signal, attempt })
      // 晚回的旧响应:序号对不上或提示已不在,直接丢弃,不顶掉新结果
      if (toast.attempt !== attempt) return
      if (![...visible, ...queue].includes(toast)) return
    } finally {
      if (toast.attempt === attempt) toast.busy = false
    }
  }

  /** 供进度条使用的实时剩余时间:计时中按已流逝时间折算 */
  const currentRemaining = (toast: Toast) => {
    const t = timers.get(toast.id)
    if (!t) return toast.remaining
    return Math.max(0, toast.remaining - (Date.now() - t.startedAt))
  }

  /** 供动作回调判断自己是不是最新一次尝试 */
  const isCurrent = (id: string, attempt: number) => {
    const toast = [...visible, ...queue].find((t) => t.id === id)
    return !!toast && toast.attempt === attempt
  }

  return {
    visible,
    queue,
    politeAnnouncement,
    assertiveAnnouncement,
    notify,
    update,
    remove,
    pause,
    resume,
    runAction,
    isCurrent,
    currentRemaining,
    onVisibilityChange,
  }
}

export const toastStore = createStore()
export type ToastStore = ReturnType<typeof createStore>
