import { computed, reactive, ref, watch } from 'vue'
import { exercises } from './merge/exercises'
import {
  buildMergedOutput,
  conflictSnapshot,
  reapplyResolutions,
  threeWayMerge,
  unresolvedBlocks,
  type MergedState,
} from './merge/merge'
import type { ConflictBlock, Exercise, Resolution } from './types'

export type TabId = 'diff' | 'merge' | 'review' | 'result'
export type DiffSide = 'ours' | 'theirs'
export type DocVersion = 'base' | 'followup'

interface SavedResult {
  fileName: string
  text: string
  createdAt: number
  conflictCount: number
}

interface PersistedExercise {
  base?: Resolution[]
  followup?: Resolution[]
  baseResult?: SavedResult
  followupResult?: SavedResult
  tab?: TabId
  diffSide?: DiffSide
}

type PersistShape = Record<string, PersistedExercise>

const STORAGE_KEY = 'merge-practice:v1'

function loadPersisted(): PersistShape {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    return raw ? (JSON.parse(raw) as PersistShape) : {}
  } catch {
    return {}
  }
}

const persisted = reactive<PersistShape>(loadPersisted())

watch(
  persisted,
  (value) => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(value))
  },
  { deep: true },
)

const currentExerciseId = ref(exercises[0].id)
const activeTab = ref<TabId>('diff')
const diffSide = ref<DiffSide>('ours')
/** 是否在看目标分支追加提交后的新版本 */
const useFollowup = ref(false)
/** 键盘导航 / 评审页跳转要聚焦的冲突块 */
const focusedBlockId = ref<string | null>(null)

const currentExercise = computed<Exercise>(
  () => exercises.find((e) => e.id === currentExerciseId.value) ?? exercises[0],
)

const hasFollowup = computed(() => Boolean(currentExercise.value.followup))
const version = computed<DocVersion>(() => (useFollowup.value && hasFollowup.value ? 'followup' : 'base'))
const activeDoc = computed(() =>
  version.value === 'followup' && currentExercise.value.followup
    ? currentExercise.value.followup.doc
    : currentExercise.value.doc,
)

const record = computed<PersistedExercise>(() => {
  const id = currentExerciseId.value
  if (!persisted[id]) persisted[id] = {}
  return persisted[id]
})

/**
 * 当前版本需要重新套用的旧决定。
 *  - base 视图：练习者在初始版本上保存的决定
 *  - followup 视图：继承 base 的全部决定，再叠加在 followup 上重做/新做的决定；
 *    同一 blockId 以 followup 的新决定为准，随后与新文档对照——
 *    未受影响的续用、受影响的标记过期待重审、冲突消失的记入 vanished。
 */
const resolutionsToReapply = computed<Resolution[]>(() => {
  const baseList = record.value.base ?? []
  if (version.value === 'base') return baseList
  const overrides = new Map((record.value.followup ?? []).map((r) => [r.blockId, r]))
  const merged = baseList.filter((r) => !overrides.has(r.blockId))
  merged.push(...overrides.values())
  return merged
})

const mergedState = computed<MergedState>(() =>
  reapplyResolutions(threeWayMerge(activeDoc.value), resolutionsToReapply.value),
)

const output = computed(() => buildMergedOutput(mergedState.value))

const conflictBlocks = computed<ConflictBlock[]>(() =>
  mergedState.value.blocks.filter((b): b is ConflictBlock => b.kind === 'conflict'),
)

const unresolved = computed(() => unresolvedBlocks(mergedState.value))

const stats = computed(() => {
  const total = conflictBlocks.value.length
  const resolvedCount = mergedState.value.resolutions.size
  const staleCount = mergedState.value.stale.size
  return {
    total,
    resolvedCount,
    staleCount,
    unresolvedCount: total - resolvedCount,
    autoCount: mergedState.value.blocks.length - total,
  }
})

/** base 视图直接改 base 决定；followup 视图把重做的决定放进 followup 覆盖列表 */
function persistVersionResolutions(list: Resolution[]): void {
  if (version.value === 'base') {
    record.value.base = list
  } else {
    record.value.followup = list
  }
}

function saveResolution(block: ConflictBlock, resolution: Omit<Resolution, 'blockId' | 'snapshot'>): void {
  const key = version.value
  const list = (record.value[key] ?? []).filter((r) => r.blockId !== block.blockId)
  list.push({
    blockId: block.blockId,
    snapshot: conflictSnapshot(block),
    ...resolution,
  })
  persistVersionResolutions(list)
}

/** 选其中一边；delete-modify 时选删除侧会保存为空文本数组 */
function chooseSide(block: ConflictBlock, side: DiffSide): void {
  const paras = side === 'ours' ? block.oursParas : block.theirsParas
  saveResolution(block, { choice: side, texts: paras.map((p) => p.text) })
}

/** 手工编辑保存（也用于把两边内容拼合后微调） */
function saveManual(block: ConflictBlock, texts: string[]): void {
  const cleaned = texts.map((t) => t.trim()).filter((t) => t.length > 0)
  saveResolution(block, { choice: 'manual', texts: cleaned })
}

function clearResolution(blockId: string): void {
  const key = version.value
  persistVersionResolutions((record.value[key] ?? []).filter((r) => r.blockId !== blockId))
}

/** 手工编辑器的初始草稿：已有决定用旧文本，否则把两边内容去重拼在一起 */
function manualDraft(block: ConflictBlock): string[] {
  const existing = mergedState.value.resolutions.get(block.blockId)
  if (existing) return [...existing.texts]
  const seen = new Set<string>()
  const draft: string[] = []
  for (const para of [...block.oursParas, ...block.theirsParas]) {
    if (!seen.has(para.text)) {
      seen.add(para.text)
      draft.push(para.text)
    }
  }
  return draft
}

const savedResult = computed<SavedResult | undefined>(() => record.value[`${version.value}Result`])

/** 全部冲突解决后确认，生成一份独立结果（可下载、持久保存） */
function confirmResult(): SavedResult | null {
  if (!output.value.resolved) return null
  const text = output.value.paragraphs.map((p) => p.text).join('\n\n')
  const result: SavedResult = {
    fileName: currentExercise.value.fileName,
    text,
    createdAt: Date.now(),
    conflictCount: conflictBlocks.value.length,
  }
  record.value[`${version.value}Result`] = result
  activeTab.value = 'result'
  return result
}

/** 清空当前版本的决定与结果，重新练习 */
function resetPractice(): void {
  delete record.value[`${version.value}`]
  delete record.value[`${version.value}Result`]
  activeTab.value = 'merge'
}

function selectExercise(id: string): void {
  currentExerciseId.value = id
  const r = persisted[id] ?? {}
  activeTab.value = r.tab ?? 'diff'
  diffSide.value = r.diffSide ?? 'ours'
  useFollowup.value = false
  focusedBlockId.value = null
}

function setTab(tab: TabId): void {
  activeTab.value = tab
  record.value.tab = tab
}

function setDiffSide(side: DiffSide): void {
  diffSide.value = side
  record.value.diffSide = side
}

function toggleFollowup(): void {
  useFollowup.value = !useFollowup.value
  focusedBlockId.value = null
}

/** 滚动并高亮指定冲突块（键盘导航与评审页占位跳转共用） */
function focusBlock(blockId: string): void {
  focusedBlockId.value = blockId
  requestAnimationFrame(() => {
    const el = document.getElementById(`conflict-${blockId}`)
    if (el && typeof el.scrollIntoView === 'function') {
      el.scrollIntoView({ behavior: 'smooth', block: 'center' })
    }
  })
}

function stepConflict(direction: 1 | -1): void {
  const pool = unresolved.value
  if (pool.length === 0) {
    focusedBlockId.value = null
    return
  }
  const ids = pool.map((b) => b.blockId)
  const current = focusedBlockId.value
  let idx = current ? ids.indexOf(current) : -1
  if (idx === -1) {
    idx = direction === 1 ? -1 : ids.length
  }
  idx = (idx + direction + ids.length) % ids.length
  focusBlock(ids[idx])
}

/** 在「分支改动」页定位某个来源段落（手工内容反查来源用） */
const locateTarget = ref<{ side: DiffSide; paraId: string } | null>(null)

function locateInDiff(side: DiffSide, paraId: string): void {
  diffSide.value = side
  activeTab.value = 'diff'
  locateTarget.value = { side, paraId }
  requestAnimationFrame(() => {
    const el = document.getElementById(`diff-${paraId}`)
    if (el && typeof el.scrollIntoView === 'function') {
      el.scrollIntoView({ behavior: 'smooth', block: 'center' })
    }
  })
}

const rawStore = {
  // 静态数据
  exercises,
  // 状态
  currentExerciseId,
  currentExercise,
  activeTab,
  diffSide,
  useFollowup,
  hasFollowup,
  version,
  activeDoc,
  focusedBlockId,
  locateTarget,
  // 计算结果
  mergedState,
  output,
  conflictBlocks,
  unresolved,
  stats,
  savedResult,
  // 操作
  chooseSide,
  saveManual,
  clearResolution,
  manualDraft,
  confirmResult,
  resetPractice,
  selectExercise,
  setTab,
  setDiffSide,
  toggleFollowup,
  focusBlock,
  stepConflict,
  locateInDiff,
}

/**
 * 模板里用的 store：reactive 会深度解包其中的 ref，
 * 组件模板直接写 store.activeTab 即可，无需 .value。
 * 脚本逻辑中仍可直接使用本模块内的原始 ref（如 activeTab.value）。
 */
/**
 * 重置全部内存状态（仅供测试在 beforeEach 中调用；
 * 真实应用里练习状态本就期望跨刷新保留，不需要重置）。
 */
export function resetStoreForTests(): void {
  currentExerciseId.value = exercises[0].id
  activeTab.value = 'diff'
  diffSide.value = 'ours'
  useFollowup.value = false
  focusedBlockId.value = null
  locateTarget.value = null
  Object.keys(persisted).forEach((k) => delete persisted[k])
}

export function useStore() {
  return reactive(rawStore)
}
