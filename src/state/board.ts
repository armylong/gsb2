import { computed, reactive, watch } from 'vue'
import { SAMPLE_SHOW } from '../data/show'
import type {
  LookItem,
  Phase,
  ResolvedLook,
  ShowDef,
  ShowTransition,
  TransitionPlan,
} from '../engine/types'
import { buildShowTransitions, planTransition, resolveSegmentLook } from '../engine/planner'
import { checkAdd, checkRemove } from '../engine/rules'
import { findItem, resolveLook } from '../engine/wardrobe'

export type Tab = 'dress' | 'change' | 'compare' | 'rehearse'

const STORAGE_KEY = 'costume-quickchange:v1'
const show: ShowDef = SAMPLE_SHOW

interface Stored {
  subs: Record<string, string>
  drafts: Record<string, Record<Phase, string[]>>
  confirmed: Record<string, { sig: string; at: number }>
  activeTab?: Tab
}

function initialDrafts(): Record<string, Record<Phase, string[]>> {
  const out: Record<string, Record<Phase, string[]>> = {}
  for (const seg of show.segments) {
    out[seg.id] = { pre: [...seg.pre.items], post: [...seg.post.items] }
  }
  return out
}

function initialSubs(): Record<string, string> {
  const out: Record<string, string> = {}
  for (const seg of show.segments) {
    Object.assign(out, seg.pre.subs, seg.post.subs)
  }
  return out
}

function readStorage(): Stored | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<Stored>
    if (!parsed || typeof parsed !== 'object') return null
    return {
      subs: parsed.subs && typeof parsed.subs === 'object' ? parsed.subs : {},
      drafts: parsed.drafts && typeof parsed.drafts === 'object' ? parsed.drafts : {},
      confirmed: parsed.confirmed && typeof parsed.confirmed === 'object' ? parsed.confirmed : {},
      activeTab: parsed.activeTab,
    }
  } catch {
    return null
  }
}

const stored = readStorage()

/** 合并本地草稿：以样例为底，只接受已知段与合法件 id，防止旧版本残留把界面弄坏。 */
function mergeDrafts(base: Record<string, Record<Phase, string[]>>) {
  const out = { ...base }
  const saved = stored?.drafts ?? {}
  const knownItems = new Set(show.wardrobe.map((it) => it.id))
  for (const seg of show.segments) {
    const part = saved[seg.id]
    if (!part) continue
    out[seg.id] = {
      pre: Array.isArray(part.pre) ? part.pre.filter((id) => knownItems.has(id)) : base[seg.id].pre,
      post: Array.isArray(part.post) ? part.post.filter((id) => knownItems.has(id)) : base[seg.id].post,
    }
  }
  return out
}

function mergeSubs(): Record<string, string> {
  const base = initialSubs()
  const out: Record<string, string> = { ...base }
  for (const [originalId, subId] of Object.entries(stored?.subs ?? {})) {
    const sub = show.substitutes.find((s) => s.id === subId && s.replaces === originalId)
    if (sub) out[originalId] = subId
  }
  return out
}

const state = reactive({
  activeTab: (stored?.activeTab ?? 'dress') as Tab,
  subs: mergeSubs(),
  drafts: mergeDrafts(initialDrafts()),
  confirmed: { ...(stored?.confirmed ?? {}) } as Record<string, { sig: string; at: number }>,
  sandbox: [...show.segments[0].pre.items] as string[],
  planCache: {} as Record<string, { sig: string; plan: TransitionPlan }>,
  report: { recomputed: [] as string[], reused: [] as string[], edit: '', at: 0 },
  allowTemporary: true,
  compare: {
    transitionKey: 'seg2:pre-post',
    subsB: {} as Record<string, string>,
  },
})

const transitions = buildShowTransitions(show)

function persist(): void {
  try {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        subs: state.subs,
        drafts: state.drafts,
        confirmed: state.confirmed,
        activeTab: state.activeTab,
      } satisfies Stored),
    )
  } catch {
    /* 隐私模式下不可写，静默降级 */
  }
}

watch(() => [state.subs, state.drafts, state.confirmed, state.activeTab], persist, { deep: true })
watch(
  () => state.activeTab,
  (tab) => {
    if (tab === 'rehearse') refreshPlans()
  },
)

export function segmentLabel(segId: string): string {
  return show.segments.find((s) => s.id === segId)?.title ?? segId
}

export function draftLook(segId: string, phase: Phase, subs = state.subs): ResolvedLook {
  return resolveLook(show, { items: state.drafts[segId]?.[phase] ?? [], subs })
}

export function lookAt(segIndex: number, phase: Phase, subs = state.subs): ResolvedLook {
  return resolveSegmentLook(show, segIndex, phase, subs)
}

export function lookSignature(look: ResolvedLook): string {
  return (
    look.items.map((it) => it.id).sort().join(',') +
    '#' +
    look.invalidated.map((x) => x.item.id).join(',')
  )
}

function planContext(t: ShowTransition) {
  const from = draftLook(show.segments[t.fromSeg].id, t.fromPhase)
  const to = draftLook(show.segments[t.toSeg].id, t.toPhase)
  return { from, to }
}

export function planInputSig(t: ShowTransition): string {
  const { from, to } = planContext(t)
  return `${lookSignature(from)}>${lookSignature(to)}:${state.allowTemporary ? 1 : 0}`
}

/** 只重算输入真正变了的换装；其余沿用缓存结果。 */
export function refreshPlans(force = false): void {
  const recomputed: string[] = []
  const reused: string[] = []
  for (const t of transitions) {
    const sig = planInputSig(t)
    const cached = state.planCache[t.key]
    if (!force && cached && cached.sig === sig) {
      reused.push(t.key)
      continue
    }
    const { from, to } = planContext(t)
    const plan = planTransition(show, from, to, { allowTemporary: state.allowTemporary })
    state.planCache[t.key] = { sig, plan }
    recomputed.push(t.key)
  }
  state.report = { recomputed, reused, edit: state.report.edit, at: Date.now() }
}

export function planWithSubs(t: ShowTransition, subs: Record<string, string>): TransitionPlan {
  const from = draftLook(show.segments[t.fromSeg].id, t.fromPhase, subs)
  const to = draftLook(show.segments[t.toSeg].id, t.toPhase, subs)
  return planTransition(show, from, to, { allowTemporary: state.allowTemporary })
}

export function planOf(t: ShowTransition): TransitionPlan {
  const sig = planInputSig(t)
  const cached = state.planCache[t.key]
  if (cached && cached.sig === sig) return cached.plan
  const { from, to } = planContext(t)
  return planTransition(show, from, to, { allowTemporary: state.allowTemporary })
}

function inputSigForSegment(segId: string): string {
  return transitions
    .filter((t) => show.segments[t.fromSeg].id === segId || show.segments[t.toSeg].id === segId)
    .map((t) => `${t.key}:${planInputSig(t)}`)
    .sort()
    .join('||')
}

export const confirmations = computed(() => {
  return show.segments.map((seg) => {
    const record = state.confirmed[seg.id]
    const sig = inputSigForSegment(seg.id)
    const status: 'none' | 'ok' | 'stale' = !record ? 'none' : record.sig === sig ? 'ok' : 'stale'
    return { segId: seg.id, title: seg.title, status, at: record?.at }
  })
})

export function confirmSegment(segId: string): void {
  state.confirmed[segId] = { sig: inputSigForSegment(segId), at: Date.now() }
}

export function unconfirmSegment(segId: string): void {
  delete state.confirmed[segId]
}

export function markEdit(label: string): void {
  state.report.edit = label
}

/* ---------- 沙盘试装 ---------- */

export function sandboxLook(): ResolvedLook {
  return resolveLook(show, { items: state.sandbox, subs: state.subs })
}

export function sandboxCheck(itemId: string) {
  return checkAdd(show, sandboxLook(), itemId)
}

export function sandboxAdd(itemId: string): boolean {
  const check = sandboxCheck(itemId)
  if (check.status === 'blocked' || check.status === 'worn') return false
  if (!state.sandbox.includes(itemId)) state.sandbox.push(itemId)
  return true
}

export function sandboxRemove(itemId: string) {
  return checkRemove(show, sandboxLook(), itemId)
}

export function sandboxRemoveDo(itemId: string): boolean {
  if (sandboxRemove(itemId).status !== 'removable') return false
  const idx = state.sandbox.indexOf(itemId)
  if (idx >= 0) state.sandbox.splice(idx, 1)
  return true
}

export function sandboxLoad(segIndex: number, phase: Phase): void {
  state.sandbox = lookAt(segIndex, phase).items.map((it) => it.originalId ?? it.id)
}

export function sandboxClear(): void {
  state.sandbox = []
}

/* ---------- 替用品 ---------- */

export function substituteFor(originalId: string): string | undefined {
  return state.subs[originalId]
}

export function availableSubstitutes(originalId: string): string[] {
  return show.substitutes.filter((s) => s.replaces === originalId).map((s) => s.id)
}

export function findSub(subId: string) {
  return show.substitutes.find((s) => s.id === subId)
}

export function commitSubstitute(originalId: string, subId: string | null): void {
  if (subId) state.subs[originalId] = subId
  else delete state.subs[originalId]
  markEdit(`${subId ? '选' : '撤'}替用品：${findItem(show, originalId)?.name ?? originalId}`)
  refreshPlans()
}

/* ---------- 段内局部修改 ---------- */

export function toggleDraftItem(segId: string, phase: Phase, itemId: string): boolean {
  const list = state.drafts[segId][phase]
  const idx = list.indexOf(itemId)
  const adding = idx < 0
  if (adding) {
    // 手改也要守规则：不能把两件占同一位置的件同时塞进一套
    if (lookHasPositionConflict(segId, phase, itemId)) return false
    list.push(itemId)
  } else {
    list.splice(idx, 1)
  }
  markEdit(`${segmentLabel(segId)}·${phase === 'pre' ? '入场' : '出场'} 局部改动`)
  refreshPlans()
  return true
}

function lookHasPositionConflict(segId: string, phase: Phase, itemId: string): boolean {
  const def = findItem(show, itemId)
  if (!def) return true
  for (const existingId of state.drafts[segId][phase]) {
    if (existingId === itemId) continue
    const existing = findItem(show, existingId)
    if (!existing) continue
    if (existing.slot === def.slot && existing.layer === def.layer) return true
    if (existing.incompatibleWith?.includes(itemId) || def.incompatibleWith?.includes(existingId)) return true
  }
  return false
}

export function resetSegment(segIndex: number): void {
  const seg = show.segments[segIndex]
  state.drafts[seg.id] = { pre: [...seg.pre.items], post: [...seg.post.items] }
  markEdit(`重置 ${seg.title}`)
  refreshPlans()
}

/* ---------- 导出 ---------- */

export interface ExportSegment {
  id: string
  title: string
  prepareItems: { id: string; name: string; kind: string; slot: string; color: string; substitutedFrom?: string }[]
  withinChange: {
    actions: number
    feasible: boolean
    steps: { action: string; item: string; detail: string; temp: boolean }[]
    problems: string[]
  }
  incomingChange: {
    label: string
    actions: number
    feasible: boolean
    steps: { action: string; item: string; detail: string; temp: boolean }[]
    problems: string[]
  } | null
  confirmed: 'ok' | 'stale' | 'none'
}

export interface ExportDoc {
  show: string
  generatedAt: string
  segments: ExportSegment[]
}

export function buildExport(): ExportDoc {
  const segments: ExportSegment[] = show.segments.map((seg, i) => {
    const pre = draftLook(seg.id, 'pre')
    const post = draftLook(seg.id, 'post')
    const ids = new Map<string, LookItem>()
    for (const it of [...pre.items, ...post.items]) ids.set(it.id, it)

    const within = transitions.find((t) => t.fromSeg === i && t.toSeg === i)!
    const withinPlan = planOf(within)
    const incoming =
      i === 0 ? null : transitions.find((t) => t.toSeg === i && t.kind === 'between')!
    const incomingPlan = incoming ? planOf(incoming) : null

    const pack = (p: TransitionPlan) => ({
      actions: p.actions,
      feasible: p.feasible,
      steps: p.sequence.map((s) => ({
        action: s.action,
        item: s.item.name,
        detail: s.detail,
        temp: !!s.temp,
      })),
      problems: p.problems.map((p) => p.message),
    })

    return {
      id: seg.id,
      title: seg.title,
      prepareItems: [...ids.values()].map((it) => ({
        id: it.id,
        name: it.name,
        kind: it.kind,
        slot: it.slot,
        color: it.color,
        ...(it.originalId ? { substitutedFrom: findItem(show, it.originalId)?.name ?? it.originalId } : {}),
      })),
      withinChange: pack(withinPlan),
      incomingChange: incomingPlan
        ? {
            label: `${show.segments[i - 1].title} → ${seg.title}`,
            ...pack(incomingPlan),
          }
        : null,
      confirmed: confirmations.value.find((c) => c.segId === seg.id)?.status ?? 'none',
    }
  })
  return { show: show.title, generatedAt: new Date().toISOString(), segments }
}

export const board = {
  show,
  state,
  transitions,
  confirmations,
  lookAt,
  draftLook,
  planOf,
  planWithSubs,
  planInputSig,
  refreshPlans,
  segmentLabel,
  confirmSegment,
  unconfirmSegment,
  markEdit,
  toggleDraftItem,
  lookHasPositionConflict,
  resetSegment,
  sandboxLook,
  sandboxCheck,
  sandboxAdd,
  sandboxRemove,
  sandboxRemoveDo,
  sandboxLoad,
  sandboxClear,
  commitSubstitute,
  availableSubstitutes,
  findSub,
  buildExport,
  findItem,
}

export type { ShowDef, ShowTransition, TransitionPlan, ResolvedLook, Phase }
export type { ItemDef, LookItem } from '../engine/types'
