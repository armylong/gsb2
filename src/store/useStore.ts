import { computed, reactive, ref, watch } from 'vue'
import type {
  BoardMode,
  ClothProject,
  Knot,
  Side,
  Stitch,
  StitchDir,
  Thread,
  ViewMode,
} from '../domain/types'
import { findAllConflicts } from '../domain/validation'
import { expectedNextDir, sideAfterStitch, sideBeforeStitch } from '../domain/geometry'
import { presetRunningStitch, presetTwoThreads } from '../domain/presets'
import { loadProject, saveProject } from '../domain/storage'

let idCounter = 0
function uid(prefix: string): string {
  idCounter += 1
  return `${prefix}-${Date.now().toString(36)}-${idCounter}`
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

const THREAD_PALETTE = ['#d8412f', '#2f6fd8', '#2fa36a', '#e8862a', '#7d4fd0', '#0f9aa0']

interface PlaybackState {
  /** 当前停在第几针(0 起);-1 表示还没开始,只看到起针线尾 */
  index: number
  playing: boolean
}

const project = reactive<ClothProject>(
  loadProject() ?? presetRunningStitch(),
)

const viewMode = ref<ViewMode>('both')
const activeThreadId = ref<string>(project.threads[0]?.id ?? '')
const selectedHoleId = ref<number | null>(null)
const boardMode = ref<BoardMode>('select')
/** 插入模式下,新针插在哪一针之前(下标);-1 表示追加到末尾 */
const insertAt = ref<number>(-1)
/** 单面板时是否在回放换面瞬间自动翻面 */
const autoFlip = ref(true)
/** 回放时是否在线段上显示顺序号 */
const showOrder = ref(true)
/** 每根线各自的回放进度,互不干扰 */
const playback = reactive<Record<string, PlaybackState>>({})

function playbackOf(threadId: string): PlaybackState {
  if (!playback[threadId]) {
    playback[threadId] = { index: -1, playing: false }
  }
  return playback[threadId]
}

// 删掉的线要清理回放状态
watch(
  () => project.threads.map((t) => t.id).join(','),
  (ids) => {
    const live = new Set(ids.split(',').filter(Boolean))
    for (const key of Object.keys(playback)) {
      if (!live.has(key)) delete playback[key]
    }
    if (!live.has(activeThreadId.value)) {
      activeThreadId.value = project.threads[0]?.id ?? ''
    }
  },
)

// 自动保存
watch(
  project,
  (value) => {
    saveProject(clone(value))
  },
  { deep: true },
)

const conflicts = computed(() => findAllConflicts(project))

const activeThread = computed<Thread | undefined>(() =>
  project.threads.find((t) => t.id === activeThreadId.value),
)

const activePlayback = computed<PlaybackState | null>(() =>
  activeThreadId.value ? playbackOf(activeThreadId.value) : null,
)

function loadPreset(key: 'running' | 'two'): void {
  stopPlayback()
  const fresh = key === 'two' ? presetTwoThreads() : presetRunningStitch()
  Object.assign(project, fresh)
  project.threads = fresh.threads
  project.knots = fresh.knots
  Object.keys(playback).forEach((k) => delete playback[k])
  activeThreadId.value = project.threads[0]?.id ?? ''
  selectedHoleId.value = null
  boardMode.value = 'select'
}

function addThread(): void {
  const used = new Set(project.threads.map((t) => t.color))
  const color = THREAD_PALETTE.find((c) => !used.has(c)) ?? THREAD_PALETTE[project.threads.length % THREAD_PALETTE.length]
  const thread: Thread = {
    id: uid('t'),
    name: `第 ${project.threads.length + 1} 根线`,
    color,
    stitches: [],
  }
  project.threads.push(thread)
  activeThreadId.value = thread.id
  boardMode.value = 'append'
}

function removeThread(threadId: string): void {
  const idx = project.threads.findIndex((t) => t.id === threadId)
  if (idx < 0) return
  stopPlayback(threadId)
  project.threads.splice(idx, 1)
  project.knots
    .filter((k) => k.threadIds.includes(threadId))
    .forEach((k) => {
      k.threadIds = k.threadIds.filter((id) => id !== threadId)
    })
  // 扎结至少要两根线,只剩一根或空了就删除
  for (let i = project.knots.length - 1; i >= 0; i--) {
    if (project.knots[i].threadIds.length < 2) project.knots.splice(i, 1)
  }
  if (activeThreadId.value === threadId) {
    activeThreadId.value = project.threads[Math.min(idx, project.threads.length - 1)]?.id ?? ''
  }
}

function renameThread(threadId: string, name: string): void {
  const t = project.threads.find((x) => x.id === threadId)
  if (t) t.name = name
}

function resolveDir(thread: Thread, index: number): StitchDir {
  if (index <= 0) {
    // 线的第一针默认扎下(线尾留正面),学生可在表格里改向
    return 'down'
  }
  // 与前一针相反是"接得上"的方向;若学生正在制造冲突场景,仍由表格改向承担
  const prev = thread.stitches[index - 1]
  return prev.dir === 'down' ? 'up' : 'down'
}

/** 在指定下标插入一针;index === 针数 时追加到末尾 */
function addStitch(threadId: string, holeId: number, index?: number): void {
  const thread = project.threads.find((t) => t.id === threadId)
  if (!thread) return
  const at = index ?? thread.stitches.length
  const dir = resolveDir(thread, at)
  const stitch: Stitch = { id: uid('s'), holeId, dir }
  thread.stitches.splice(at, 0, stitch)
  const pb = playbackOf(threadId)
  if (at <= pb.index) pb.index += 1
}

function removeStitch(threadId: string, stitchId: string): void {
  const thread = project.threads.find((t) => t.id === threadId)
  if (!thread) return
  const idx = thread.stitches.findIndex((s) => s.id === stitchId)
  if (idx < 0) return
  thread.stitches.splice(idx, 1)
  const pb = playbackOf(threadId)
  if (idx <= pb.index) pb.index = Math.max(-1, pb.index - 1)
}

/** 学生手动改某一针的方向;相邻处若接不上,冲突会自动标红 */
function toggleStitchDir(threadId: string, stitchId: string): void {
  const thread = project.threads.find((t) => t.id === threadId)
  const stitch = thread?.stitches.find((s) => s.id === stitchId)
  if (!stitch) return
  stitch.dir = stitch.dir === 'down' ? 'up' : 'down'
}

/**
 * 学生选择的修复法:在冲突边界补一针。
 * 新针方向取边界右针的反向,孔位默认复用右针孔(可在弹窗里换孔)。
 */
function fixConflictByInsert(threadId: string, boundaryIndex: number, holeId: number): void {
  const thread = project.threads.find((t) => t.id === threadId)
  if (!thread) return
  const right = thread.stitches[boundaryIndex + 1]
  if (!right) return
  const dir: StitchDir = right.dir === 'down' ? 'up' : 'down'
  thread.stitches.splice(boundaryIndex + 1, 0, {
    id: uid('s'),
    holeId,
    dir,
    note: '补针修复',
  })
}

function addKnot(holeId: number, threadIds: string[]): void {
  const unique = [...new Set(threadIds)]
  if (unique.length < 2) return
  const existing = project.knots.find((k) => k.holeId === holeId)
  if (existing) {
    existing.threadIds = [...new Set([...existing.threadIds, ...unique])]
    return
  }
  const knot: Knot = { id: uid('k'), holeId, threadIds: unique }
  project.knots.push(knot)
}

function removeKnot(knotId: string): void {
  const idx = project.knots.findIndex((k) => k.id === knotId)
  if (idx >= 0) project.knots.splice(idx, 1)
}

function selectThread(threadId: string): void {
  // 要求 5:切换查看对象只在这里发生;编辑其它线不会改掉正在看的线
  activeThreadId.value = threadId
}

function selectHole(holeId: number | null): void {
  selectedHoleId.value = holeId
}

function setViewMode(mode: ViewMode): void {
  viewMode.value = mode
}

function setBoardMode(mode: BoardMode): void {
  boardMode.value = mode
  if (mode !== 'insert') insertAt.value = -1
}

function setInsertAt(index: number): void {
  insertAt.value = index
  boardMode.value = 'insert'
}

/* ---------------- 回放 ---------------- */

function currentSide(threadId: string): Side | null {
  const thread = project.threads.find((t) => t.id === threadId)
  const pb = playbackOf(threadId)
  if (!thread || pb.index < 0) return null
  return sideAfterStitch(thread.stitches[pb.index])
}

/** 起针之前线头所在面(第一针的反方向那一面) */
function startSide(threadId: string): Side | null {
  const thread = project.threads.find((t) => t.id === threadId)
  if (!thread || thread.stitches.length === 0) return null
  return thread.stitches[0].dir === 'down' ? 'front' : 'back'
}

function playStep(threadId: string, delta: number): void {
  const thread = project.threads.find((t) => t.id === threadId)
  if (!thread) return
  const pb = playbackOf(threadId)
  const next = Math.min(thread.stitches.length - 1, Math.max(-1, pb.index + delta))
  pb.index = next
  if (autoFlip.value && next >= 0 && viewMode.value !== 'both') {
    const side = sideAfterStitch(thread.stitches[next])
    if (side !== viewMode.value) viewMode.value = side
  }
}

function resetPlayback(threadId?: string): void {
  const id = threadId ?? activeThreadId.value
  if (id) playbackOf(id).index = -1
}

let timer: ReturnType<typeof setInterval> | null = null
function stopPlayback(threadId?: string): void {
  if (threadId) {
    playbackOf(threadId).playing = false
    const anyPlaying = Object.values(playback).some((p) => p.playing)
    if (!anyPlaying && timer) {
      clearInterval(timer)
      timer = null
    }
    return
  }
  Object.values(playback).forEach((p) => (p.playing = false))
  if (timer) {
    clearInterval(timer)
    timer = null
  }
}

function togglePlaying(threadId: string): void {
  const thread = project.threads.find((t) => t.id === threadId)
  if (!thread || thread.stitches.length === 0) return
  const pb = playbackOf(threadId)
  if (pb.playing) {
    stopPlayback(threadId)
    return
  }
  if (pb.index >= thread.stitches.length - 1) pb.index = -1
  pb.playing = true
  if (!timer) {
    timer = setInterval(() => {
      const id = Object.keys(playback).find((key) => playback[key].playing)
      if (!id) {
        stopPlayback()
        return
      }
      const t = project.threads.find((x) => x.id === id)
      const state = playback[id]
      if (!t || state.index >= t.stitches.length - 1) {
        state.playing = false
        stopPlayback(id)
        return
      }
      playStep(id, 1)
    }, 900)
  }
}

/** 当前停住的这一针,线是从哪一面穿向哪一面 */
function currentPassLabel(threadId: string): { from: Side; to: Side; holeId: number } | null {
  const thread = project.threads.find((t) => t.id === threadId)
  const pb = playbackOf(threadId)
  if (!thread || pb.index < 0) return null
  const stitch = thread.stitches[pb.index]
  const from = sideBeforeStitch(thread.stitches, pb.index)
  return {
    from: from ?? (stitch.dir === 'down' ? 'front' : 'back'),
    to: sideAfterStitch(stitch),
    holeId: stitch.holeId,
  }
}

export function useStore() {
  return {
    // state
    project,
    viewMode,
    activeThreadId,
    selectedHoleId,
    boardMode,
    insertAt,
    autoFlip,
    showOrder,
    playback,
    // getters
    conflicts,
    activeThread,
    activePlayback,
    // preset / threads
    loadPreset,
    addThread,
    removeThread,
    renameThread,
    // stitches
    addStitch,
    removeStitch,
    toggleStitchDir,
    fixConflictByInsert,
    expectedNext: (thread: Thread) => expectedNextDir(thread.stitches),
    // knots
    addKnot,
    removeKnot,
    // selection / view
    selectThread,
    selectHole,
    setViewMode,
    setBoardMode,
    setInsertAt,
    // playback
    playbackOf,
    currentSide,
    startSide,
    currentPassLabel,
    playStep,
    resetPlayback,
    togglePlaying,
    stopPlayback,
  }
}
