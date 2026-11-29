import { computed, ref, type ComputedRef, type Ref } from 'vue'
import { clampFont, clampWidth, themeFor } from '@/engine/themes'
import { planLayout } from '@/engine/planner'
import type {
  BackgroundSource,
  Block,
  EditableField,
  EmailDoc,
  ImagePolicy,
  LayoutPlan,
  ReadingEnv,
  ReadingRules,
  SourceKind,
  ThemeKey,
  WindowMeasurement,
} from '@/engine/types'
import { SAMPLE_DOCS, findDoc } from '@/data/docs'
import { SAMPLE_IMAGES, type SampleImageKey } from '@/data/images'
import { SCENARIOS, type ScenarioKey } from './scenarios'

export interface WindowConfig {
  id: 'A' | 'B'
  source: SourceKind
  env: ReadingEnv
}

export interface HistoryEntry {
  label: string
  draft: EmailDoc
  revision: number
}

export const DEFAULT_RULES: ReadingRules = {
  trustOuterFontSize: false,
  backgroundSource: 'inline-only',
  images: 'show',
  stackColumnsOnNarrow: true,
  narrowMinFontScale: false,
  showImageAltWhenHidden: true,
}

const HISTORY_LIMIT = 80

/**
 * 文档是完全 JSON 安全的纯数据 (字符串/数字/数组), 用 JSON 深拷贝即可。
 * 不用 structuredClone: Vue 的响应式代理不能被 structuredClone 克隆。
 */
function cloneDoc(doc: EmailDoc): EmailDoc {
  return JSON.parse(JSON.stringify(doc)) as EmailDoc
}

function baseEnv(id: 'A' | 'B', widthPx: number, fontPx: number): ReadingEnv {
  return {
    id,
    bodyWidthPx: widthPx,
    baseFontSizePx: fontPx,
    theme: 'paper',
    rules: { ...DEFAULT_RULES },
  }
}

export interface WorkspaceOptions {
  docId?: string
}

export interface Workspace {
  docId: Ref<string>
  original: Ref<EmailDoc>
  draft: Ref<EmailDoc>
  revision: Ref<number>
  selectedBlockId: Ref<string | null>
  hiddenBlockIds: Ref<ReadonlySet<string>>
  showGhosts: Ref<boolean>
  focusTick: Ref<number>
  windows: Ref<Record<'A' | 'B', WindowConfig>>
  history: Ref<HistoryEntry[]>
  measurements: Ref<Record<'A' | 'B', WindowMeasurement | null>>
  plans: ComputedRef<Record<'A' | 'B', LayoutPlan>>
  selectedBlock: ComputedRef<Block | null>
  hasDraftChanges: ComputedRef<boolean>
  canUndo: ComputedRef<boolean>
  undoLabel: ComputedRef<string | null>
  selectDoc: (docId: string) => void
  selectBlock: (blockId: string | null) => void
  editField: (blockId: string, field: EditableField, value: string) => boolean
  setBlockImage: (blockId: string, imageKey: SampleImageKey | null) => boolean
  setBlockHidden: (blockId: string, hidden: boolean) => void
  toggleBlockHidden: (blockId: string) => void
  focusBlock: (blockId: string) => void
  undo: () => boolean
  resetDraft: () => void
  setWindowSource: (id: 'A' | 'B', source: SourceKind) => void
  setWindowWidth: (id: 'A' | 'B', widthPx: number) => void
  setWindowFont: (id: 'A' | 'B', fontPx: number) => void
  setWindowTheme: (id: 'A' | 'B', theme: ThemeKey) => void
  setRule: <K extends keyof ReadingRules>(
    id: 'A' | 'B',
    key: K,
    value: ReadingRules[K],
  ) => void
  setImagePolicy: (id: 'A' | 'B', policy: ImagePolicy) => void
  setBackgroundSource: (id: 'A' | 'B', source: BackgroundSource) => void
  copyRules: (from: 'A' | 'B', to: 'A' | 'B') => void
  applyScenario: (key: ScenarioKey) => void
  storeMeasurement: (id: 'A' | 'B', measurement: WindowMeasurement) => boolean
  measurementFor: (id: 'A' | 'B') => WindowMeasurement | null
}

export function createWorkspace(options: WorkspaceOptions = {}): Workspace {
  const initialDoc = findDoc(options.docId ?? 'doc-note') ?? SAMPLE_DOCS[0]!
  const docId = ref(initialDoc.id)
  const original = ref<EmailDoc>(cloneDoc(initialDoc))
  const draft = ref<EmailDoc>(cloneDoc(initialDoc))
  const revision = ref(0)
  const selectedBlockId = ref<string | null>(initialDoc.blocks[0]?.id ?? null)
  const hiddenBlockIds = ref<ReadonlySet<string>>(new Set())
  const showGhosts = ref(true)
  const focusTick = ref(0)
  const history = ref<HistoryEntry[]>([])
  const windows = ref<Record<'A' | 'B', WindowConfig>>({
    A: {
      id: 'A',
      source: 'original',
      env: baseEnv('A', 375, 16),
    },
    B: {
      id: 'B',
      source: 'draft',
      env: {
        ...baseEnv('B', 320, 15),
        rules: { ...DEFAULT_RULES, images: 'hide-active' },
      },
    },
  })
  const measurements = ref<Record<'A' | 'B', WindowMeasurement | null>>({
    A: null,
    B: null,
  })

  const plans = computed<Record<'A' | 'B', LayoutPlan>>(() => {
    const hidden = hiddenBlockIds.value
    const build = (win: WindowConfig) => {
      const doc = win.source === 'original' ? original.value : draft.value
      return planLayout({
        doc,
        env: win.env,
        theme: themeFor(win.env.theme),
        revision: win.source === 'original' ? 0 : revision.value,
        hiddenBlockIds: hidden,
      })
    }
    return { A: build(windows.value.A), B: build(windows.value.B) }
  })

  const selectedBlock = computed<Block | null>(() => {
    const id = selectedBlockId.value
    if (!id) return null
    return (
      draft.value.blocks.find((block) => block.id === id) ??
      original.value.blocks.find((block) => block.id === id) ??
      null
    )
  })

  const hasDraftChanges = computed(
    () => JSON.stringify(draft.value) !== JSON.stringify(original.value),
  )
  const canUndo = computed(() => history.value.length > 0)
  const undoLabel = computed(() => history.value[history.value.length - 1]?.label ?? null)

  const pushHistory = (label: string) => {
    history.value = [
      ...history.value.slice(-(HISTORY_LIMIT - 1)),
      { label, draft: cloneDoc(draft.value), revision: revision.value },
    ]
  }

  const resetMeasurements = () => {
    measurements.value = { A: null, B: null }
  }

  const loadDoc = (doc: EmailDoc, selectedId?: string) => {
    docId.value = doc.id
    original.value = cloneDoc(doc)
    draft.value = cloneDoc(doc)
    revision.value = 0
    history.value = []
    hiddenBlockIds.value = new Set()
    selectedBlockId.value = selectedId ?? doc.blocks[0]?.id ?? null
    resetMeasurements()
  }

  const selectDoc = (id: string) => {
    const doc = findDoc(id)
    if (doc) loadDoc(doc)
  }

  const selectBlock = (blockId: string | null) => {
    if (!blockId) {
      selectedBlockId.value = null
      return
    }
    focusBlock(blockId)
  }

  const focusBlock = (blockId: string) => {
    selectedBlockId.value = blockId
    focusTick.value += 1
  }

  const editField = (blockId: string, field: EditableField, value: string): boolean => {
    const block = draft.value.blocks.find((item) => item.id === blockId)
    if (!block) return false
    const record = block as unknown as Record<string, unknown>
    if (!(field in record)) return false
    const next: unknown = field === 'lines' ? value.split('\n') : value
    if (JSON.stringify(record[field]) === JSON.stringify(next)) return false
    pushHistory(`${blockId} · ${field}`)
    record[field] = next
    revision.value += 1
    return true
  }

  const setBlockImage = (blockId: string, imageKey: SampleImageKey | null): boolean => {
    const block = draft.value.blocks.find((item) => item.id === blockId)
    if (!block) return false
    if (block.kind !== 'note' && block.kind !== 'invite-card' && block.kind !== 'hero') {
      return false
    }
    const next = imageKey ? SAMPLE_IMAGES[imageKey] : null
    if (block.kind === 'hero' && next === null) return false
    const currentKey = block.image ? block.image.key : null
    const nextKey = next ? next.key : null
    if (currentKey === nextKey) return false
    pushHistory(`${blockId} · 样图`)
    block.image = next
    revision.value += 1
    return true
  }

  const undo = (): boolean => {
    const last = history.value[history.value.length - 1]
    if (!last) return false
    draft.value = cloneDoc(last.draft)
    revision.value += 1
    history.value = history.value.slice(0, -1)
    return true
  }

  const resetDraft = () => {
    if (!hasDraftChanges.value) return
    pushHistory('重置修改稿')
    draft.value = cloneDoc(original.value)
    revision.value += 1
  }

  const setBlockHidden = (blockId: string, hidden: boolean) => {
    const next = new Set(hiddenBlockIds.value)
    if (hidden) next.add(blockId)
    else next.delete(blockId)
    hiddenBlockIds.value = next
  }

  const toggleBlockHidden = (blockId: string) => {
    setBlockHidden(blockId, !hiddenBlockIds.value.has(blockId))
  }

  const updateWindow = (id: 'A' | 'B', mutate: (win: WindowConfig) => void) => {
    const current = windows.value[id]
    const next: WindowConfig = {
      ...current,
      env: { ...current.env, rules: { ...current.env.rules } },
    }
    mutate(next)
    windows.value = { ...windows.value, [id]: next }
  }

  const setWindowSource = (id: 'A' | 'B', source: SourceKind) => {
    updateWindow(id, (win) => {
      win.source = source
    })
  }

  const setWindowWidth = (id: 'A' | 'B', widthPx: number) => {
    updateWindow(id, (win) => {
      win.env.bodyWidthPx = clampWidth(widthPx)
    })
  }

  const setWindowFont = (id: 'A' | 'B', fontPx: number) => {
    updateWindow(id, (win) => {
      win.env.baseFontSizePx = clampFont(fontPx)
    })
  }

  const setWindowTheme = (id: 'A' | 'B', theme: ThemeKey) => {
    updateWindow(id, (win) => {
      win.env.theme = theme
    })
  }

  const setRule = <K extends keyof ReadingRules>(
    id: 'A' | 'B',
    key: K,
    value: ReadingRules[K],
  ) => {
    updateWindow(id, (win) => {
      win.env.rules[key] = value
    })
  }

  const setImagePolicy = (id: 'A' | 'B', policy: ImagePolicy) => {
    setRule(id, 'images', policy)
  }

  const setBackgroundSource = (id: 'A' | 'B', source: BackgroundSource) => {
    setRule(id, 'backgroundSource', source)
  }

  const copyRules = (from: 'A' | 'B', to: 'A' | 'B') => {
    if (from === to) return
    updateWindow(to, (win) => {
      win.env.rules = { ...windows.value[from].env.rules }
    })
  }

  const applyScenario = (key: ScenarioKey) => {
    const scenario = SCENARIOS.find((item) => item.key === key)
    if (!scenario) return
    const doc = findDoc(scenario.docId)
    if (!doc) return
    loadDoc(doc, scenario.selectedBlockId)
    const apply = (id: 'A' | 'B'): WindowConfig => {
      const spec = scenario.windows[id]
      return {
        id,
        source: spec.source,
        env: {
          id,
          bodyWidthPx: spec.bodyWidthPx,
          baseFontSizePx: spec.baseFontSizePx,
          theme: spec.theme,
          rules: { ...DEFAULT_RULES, ...spec.rules },
        },
      }
    }
    windows.value = { A: apply('A'), B: apply('B') }
    resetMeasurements()
  }

  /**
   * 只有签名与当前规划一致才接收测量: 环境一变, 旧测量立即作废,
   * 不会把 A 窗口的数据用到 B, 也不会把旧字号下的折行用到新字号。
   */
  const storeMeasurement = (id: 'A' | 'B', measurement: WindowMeasurement): boolean => {
    if (measurement.signature !== plans.value[id].signature) return false
    if (measurements.value[id] === measurement) return true
    measurements.value = { ...measurements.value, [id]: measurement }
    return true
  }

  const measurementFor = (id: 'A' | 'B'): WindowMeasurement | null => {
    const measurement = measurements.value[id]
    if (!measurement) return null
    return measurement.signature === plans.value[id].signature ? measurement : null
  }

  return {
    docId,
    original,
    draft,
    revision,
    selectedBlockId,
    hiddenBlockIds,
    showGhosts,
    focusTick,
    windows,
    history,
    measurements,
    plans,
    selectedBlock,
    hasDraftChanges,
    canUndo,
    undoLabel,
    selectDoc,
    selectBlock,
    editField,
    setBlockImage,
    setBlockHidden,
    toggleBlockHidden,
    focusBlock,
    undo,
    resetDraft,
    setWindowSource,
    setWindowWidth,
    setWindowFont,
    setWindowTheme,
    setRule,
    setImagePolicy,
    setBackgroundSource,
    copyRules,
    applyScenario,
    storeMeasurement,
    measurementFor,
  }
}
