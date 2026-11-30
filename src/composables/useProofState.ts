import { computed, reactive, ref } from 'vue'
import {
  buildVolumes,
  defaultVolumeSizes,
  type BlankPlacement,
  type FlipAxis,
  type ImpositionConfig,
  type ReadDirection,
  type Volume,
} from '../lib/imposition'

export interface Settings {
  pageCount: number
  direction: ReadDirection
  flipAxis: FlipAxis
  blankPlacement: BlankPlacement
  maxSheetsPerVolume: number
  /** 空数组 = 自动拆分;否则与 pageCount 求和一致时生效 */
  volumeSizes: number[]
}

export type PrintScope =
  | { kind: 'none' }
  | { kind: 'sheet'; volume: number; sheet: number }
  | { kind: 'volume'; volume: number }

const DEFAULT_SETTINGS: Settings = {
  pageCount: 8,
  direction: 'ltr',
  flipAxis: 'vertical',
  blankPlacement: 'tail',
  maxSheetsPerVolume: 4,
  volumeSizes: [],
}

const settings = reactive<Settings>({ ...DEFAULT_SETTINGS })
const history = ref<Settings[]>([])
const selectedPage = ref<number | null>(1)
const activeVolume = ref(0)
const printScope = ref<PrintScope>({ kind: 'none' })

function config(): ImpositionConfig {
  return { ...settings }
}

const volumes = computed<Volume[]>(() => buildVolumes(config()))

const canUndo = computed(() => history.value.length > 0)

function sanitize(patch: Partial<Settings>): Partial<Settings> {
  const out: Partial<Settings> = { ...patch }
  if (out.pageCount !== undefined) {
    out.pageCount = Math.min(200, Math.max(1, Math.round(out.pageCount)))
  }
  if (out.maxSheetsPerVolume !== undefined) {
    out.maxSheetsPerVolume = Math.min(20, Math.max(1, Math.round(out.maxSheetsPerVolume)))
  }
  if (out.volumeSizes !== undefined) {
    out.volumeSizes = out.volumeSizes
      .map((s) => Math.round(s))
      .filter((s) => Number.isInteger(s) && s >= 1)
  }
  return out
}

/** 记录当前快照后再打补丁(无实际变化不入历史) */
function update(rawPatch: Partial<Settings>) {
  const patch = sanitize(rawPatch)
  const before = JSON.stringify(settings)
  Object.assign(settings, patch)
  const after = JSON.stringify(settings)
  if (after !== before) {
    history.value.push(JSON.parse(before) as Settings)
  }
  if (activeVolume.value >= volumes.value.length) activeVolume.value = 0
}

function undo() {
  const prev = history.value.pop()
  if (!prev) return
  Object.assign(settings, prev)
  if (activeVolume.value >= volumes.value.length) activeVolume.value = 0
}

function resetAll() {
  const before = JSON.stringify(settings)
  const defaults = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as Settings
  if (JSON.stringify(defaults) === before) return
  history.value.push(JSON.parse(before) as Settings)
  Object.assign(settings, defaults)
  activeVolume.value = 0
  selectedPage.value = 1
}

/** 自动拆分方案(供拆分编辑器做基准) */
const autoSizes = computed(() => defaultVolumeSizes(settings.pageCount, settings.maxSheetsPerVolume))

/** 实际生效的每册真实页数 */
const effectiveSizes = computed(() => volumes.value.map((v) => v.realPages.length))

/** 仅供测试:回到默认态并清空历史 */
function _resetForTests() {
  Object.assign(settings, JSON.parse(JSON.stringify(DEFAULT_SETTINGS)))
  history.value = []
  selectedPage.value = 1
  activeVolume.value = 0
  printScope.value = { kind: 'none' }
}

export function useProofState() {
  return {
    settings,
    volumes,
    history,
    canUndo,
    update,
    undo,
    resetAll,
    _resetForTests,
    selectedPage,
    activeVolume,
    printScope,
    autoSizes,
    effectiveSizes,
  }
}
