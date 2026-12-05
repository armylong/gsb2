import { computed, nextTick } from 'vue'
import type { CorrectionSpec, ProcessEvent, ProcessKey, Revision } from '../types'
import { applyCorrection, away, feed, reading, toast } from './console'
import { makeAdHocCorrection } from '../data/generator'
import { keeper } from '../ui/keeper'

const afterPaint = () =>
  new Promise<void>((resolve) =>
    requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
  )

/* ---------------- 派生列表 ---------------- */

/** 当前筛选条件下可见的事件（顺序仍为发生时刻序） */
export const visibleEvents = computed<ProcessEvent[]>(() =>
  feed.events.filter((e) => {
    if (reading.processFilter !== 'all' && e.process !== reading.processFilter) return false
    if (reading.abnormalOnly && e.status === 'ok') return false
    return true
  }),
)

export const isFiltered = computed(
  () => reading.processFilter !== 'all' || reading.abnormalOnly,
)

/* ---------------- 筛选 ---------------- */

export function setProcessFilter(p: ProcessKey | 'all') {
  reading.processFilter = p
}

export function toggleAbnormalOnly() {
  reading.abnormalOnly = !reading.abnormalOnly
}

/** 清除筛选；位置恢复由 EventFeed 监听 isFiltered 后按 reading.memory 执行 */
export function clearFilters() {
  reading.processFilter = 'all'
  reading.abnormalOnly = false
}

export const abnormalCount = computed(() => feed.events.filter((e) => e.status !== 'ok').length)

/** 走开期间到达、且尚未真正浏览的新条目（按送达顺序） */
export const unreadNewEvents = computed<ProcessEvent[]>(() =>
  away.newIds
    .filter((id) => !away.read[id])
    .map((id) => feed.events.find((e) => e.id === id))
    .filter((e): e is ProcessEvent => Boolean(e)),
)

export const awayNewEvents = computed<ProcessEvent[]>(() =>
  away.newIds
    .map((id) => feed.events.find((e) => e.id === id))
    .filter((e): e is ProcessEvent => Boolean(e)),
)

export const unreadLateCount = computed(
  () => unreadNewEvents.value.filter((e) => e.late).length,
)

/** 全部更正动态（按更正到达时间倒序） */
export const correctionFeed = computed<{ ev: ProcessEvent; rev: Revision }[]>(() => {
  const list: { ev: ProcessEvent; rev: Revision }[] = []
  for (const ev of feed.events) {
    for (const rev of ev.revisions) list.push({ ev, rev })
  }
  return list.sort((a, b) => b.rev.at - a.rev.at)
})

/* ---------------- 阅读标记 ---------------- */

export function markRead(id: string) {
  if (away.newIds.includes(id)) away.read[id] = true
}

export function markAllAwayRead() {
  for (const id of away.newIds) away.read[id] = true
  toast('走开期间的新条目已全部标记为已浏览', 'success')
}

export function selectEvent(id: string | null) {
  reading.selectedId = id
  if (id) markRead(id)
}

/** 展开/收起卡片：以该卡片顶边为锚做滚动补偿，高度变化时屏幕文字保持稳定 */
export function toggleExpand(id: string) {
  const willExpand = !reading.expanded[id]
  // 变更前抓取该卡片位置（它必然在视口内被点击/键盘选中）
  keeper.capture(id)
  reading.expanded[id] = willExpand
  selectEvent(id)
  void nextTick()
    .then(afterPaint)
    .then(() => {
      keeper.restore()
      if (reading.following) keeper.scrollToBottom(false)
    })
}

/* ---------------- 跟随 / 滚动 ---------------- */

export function setFollowing(v: boolean) {
  if (reading.following === v) return
  reading.following = v
  if (v) {
    // 切回跟随只改变滚动模式；待阅读标记保留，由真实浏览（可见/选择/跳转）更新
    nextTick(() => keeper.scrollToBottom(false))
  }
}

/** 滚动事件中根据距底距离同步跟随状态（程序化滚动的短窗口内忽略） */
export function syncFollowByScroll() {
  if (keeper.isProgrammaticScroll()) return
  const nearBottom = keeper.distanceToBottom() <= 64
  if (nearBottom !== reading.following) reading.following = nearBottom
}

/* ---------------- 键盘上下移动 ---------------- */

export function moveSelection(delta: 1 | -1) {
  const list = visibleEvents.value
  if (list.length === 0) return
  const idx = list.findIndex((e) => e.id === reading.selectedId)
  let next: ProcessEvent
  if (idx === -1) {
    next = delta > 0 ? list[0] : list[list.length - 1]
  } else {
    const ni = Math.min(list.length - 1, Math.max(0, idx + delta))
    next = list[ni]
  }
  selectEvent(next.id)
  keeper.ensureVisible(next.id)
}

/* ---------------- 跳转新事件 / 定位更正 ---------------- */

/** 跳转到指定事件；若被当前筛选隐藏，则临时解除筛选（不触发“回位”记忆） */
export async function jumpToEvent(id: string, opts: { expand?: boolean } = {}) {
  const ev = feed.events.find((e) => e.id === id)
  if (!ev) return
  const hiddenByFilter =
    (reading.processFilter !== 'all' && ev.process !== reading.processFilter) ||
    (reading.abnormalOnly && ev.status === 'ok')
  if (hiddenByFilter) {
    reading.processFilter = 'all'
    reading.abnormalOnly = false
    reading.memory = null
    toast('该条目被当前筛选隐藏，已暂时显示全部工序', 'info', 2200)
    await nextTick()
    await afterPaint()
  }
  if (opts.expand) reading.expanded[id] = true
  reading.selectedId = id
  markRead(id)
  await nextTick()
  await afterPaint()
  keeper.centerCard(id, true)
}

/**
 * 依次跳转走开期间的新条目：
 * 在完整到达队列（按送达顺序）中，从当前选中位置沿 dir 方向找下一条未读；
 * 若全部已读，则沿队列移动相邻一条，保证事件刷得快时键盘仍能继续翻。
 */
export function jumpNew(dir: 1 | -1) {
  const all = awayNewEvents.value
  if (all.length === 0) {
    toast('还没有“走开期间”到达的新条目：先向上翻离底部试试', 'info', 3200)
    return
  }
  const curIdx = all.findIndex((e) => e.id === reading.selectedId)

  let target: ProcessEvent | undefined
  for (let step = 1; step <= all.length; step++) {
    const i = (((curIdx + dir * step) % all.length) + all.length) % all.length
    if (!away.read[all[i].id]) {
      target = all[i]
      break
    }
  }
  let allRead = false
  if (!target) {
    allRead = true
    const i =
      curIdx === -1
        ? dir > 0
          ? 0
          : all.length - 1
        : (((curIdx + dir) % all.length) + all.length) % all.length
    target = all[i]
  }

  const queuePos = all.findIndex((e) => e.id === target!.id) + 1
  void jumpToEvent(target.id)
  const lateHint = target.late ? '（补到条目，已按发生时刻归位）' : ''
  toast(
    `新条 ${queuePos}/${all.length}${lateHint}${allRead ? ' · 队列已全部浏览，继续翻看' : ''}`,
    'info',
    1800,
  )
}

export function locateCorrection(eventId: string) {
  void jumpToEvent(eventId, { expand: true })
}

/* ---------------- 更正节拍的目标解析 ---------------- */

function cardInViewport(id: string): boolean {
  const el = keeper.scroller
  const card = el?.querySelector<HTMLElement>(`[data-event-id="${CSS.escape(id)}"]`)
  if (!el || !card) return false
  const r = card.getBoundingClientRect()
  const er = el.getBoundingClientRect()
  const visibleH = Math.min(r.bottom, er.bottom) - Math.max(r.top, er.top)
  return visibleH > 80
}

/**
 * 执行更正节拍：
 * 1. 若用户当前正展开某张视口内卡片 → 就更正这张（为其生成匹配字段的更正）；
 * 2. 否则若脚本锚点要求自动展开（样例二核心条目）→ 锚定后展开再更正；
 * 3. 否则直接在原卡片上留痕。
 */
export async function resolveCorrectCue(spec: CorrectionSpec) {
  const expandedInView = Object.keys(reading.expanded).filter(
    (id) => reading.expanded[id] && cardInViewport(id),
  )

  let resolved = spec
  let targetId = spec.targetId

  if (expandedInView.length > 0) {
    // 多个展开时取最靠近视口中心的一张
    const el = keeper.scroller
    const center = el ? el.getBoundingClientRect().top + el.clientHeight / 2 : 0
    expandedInView.sort((a, b) => {
      const ca = el?.querySelector<HTMLElement>(`[data-event-id="${CSS.escape(a)}"]`)?.getBoundingClientRect()
      const cb = el?.querySelector<HTMLElement>(`[data-event-id="${CSS.escape(b)}"]`)?.getBoundingClientRect()
      const da = ca ? Math.abs(ca.top + ca.height / 2 - center) : Infinity
      const db = cb ? Math.abs(cb.top + cb.height / 2 - center) : Infinity
      return da - db
    })
    const chosenId = expandedInView[0]
    const chosen = feed.events.find((e) => e.id === chosenId)
    if (chosen) {
      targetId = chosen.id
      if (spec.targetId !== chosen.id) resolved = makeAdHocCorrection(chosen)
    }
  } else if (spec.autoExpand && spec.targetId) {
    const target = feed.events.find((e) => e.id === spec.targetId)
    if (target && !reading.expanded[target.id]) {
      keeper.capture(reading.selectedId)
      reading.expanded[target.id] = true
      reading.selectedId = target.id
      await nextTick()
      await afterPaint()
      keeper.restore()
    }
  }

  const result = applyCorrection(resolved)
  if (result) {
    toast(`原条目已更正：${result.title}（变更前后已留痕）`, 'success', 3400)
    // 更正发生在视口外时，给一个可点击的定位提示（右侧更正动态也可直达）
    if (!cardInViewport(result.id)) {
      // 不强制抢夺滚动；rail / 卡片徽标可跳转
    }
  }
}
