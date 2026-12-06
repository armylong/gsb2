// 全局状态：卡片/素材编辑、顺序调整、基线存取、本地持久化
import { computed, reactive, watch } from 'vue'
import type { Baseline, CourseCard, ImageAsset, TranscriptEntry } from '../types.ts'
import { INITIAL_ASSETS, INITIAL_CARDS } from '../data/mock.ts'
import { buildTranscript, detectIssues, diffBaseline, summarizeDiff } from './engine.ts'

const STORAGE_KEY = 'a11y-check-state-v1'

interface Persisted {
  assets: ImageAsset[]
  cards: CourseCard[]
  baseline: Baseline | null
}

function loadPersisted(): Persisted | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Persisted
    if (!Array.isArray(parsed.cards) || !Array.isArray(parsed.assets)) return null
    return parsed
  } catch {
    return null
  }
}

const persisted = loadPersisted()

export const state = reactive({
  assets: (persisted?.assets ?? structuredClone(INITIAL_ASSETS)) as ImageAsset[],
  cards: (persisted?.cards ?? structuredClone(INITIAL_CARDS)) as CourseCard[],
  baseline: (persisted?.baseline ?? null) as Baseline | null,
  selectedCardId: null as string | null,
})

watch(
  () => ({ assets: state.assets, cards: state.cards, baseline: state.baseline }),
  (v) => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(v))
    } catch {
      /* 存储不可用时静默降级 */
    }
  },
  { deep: true },
)

export const transcript = computed<TranscriptEntry[]>(() => buildTranscript(state.cards, state.assets))
export const issues = computed(() => detectIssues(state.cards, state.assets, transcript.value))
export const diff = computed(() => (state.baseline ? diffBaseline(state.baseline, transcript.value) : []))
export const diffSummary = computed(() => summarizeDiff(diff.value))

export const selectedCard = computed(
  () => state.cards.find((c) => c.id === state.selectedCardId) ?? null,
)

export function selectCard(id: string): void {
  state.selectedCardId = id
}

export function updateCard(id: string, patch: Partial<CourseCard>): void {
  const i = state.cards.findIndex((c) => c.id === id)
  if (i >= 0) state.cards[i] = { ...state.cards[i], ...patch }
}

export function updateAsset(id: string, patch: Partial<ImageAsset>): void {
  const i = state.assets.findIndex((a) => a.id === id)
  if (i >= 0) state.assets[i] = { ...state.assets[i], ...patch }
}

let seq = 100
export function addCard(): void {
  const id = `c${++seq}`
  state.cards.push({
    id,
    title: `新卡片 ${id}`,
    purpose: 'informative',
    assetId: state.assets[0]?.id ?? '',
    localAlt: '',
    caption: '',
    captionVisible: true,
    linkText: '',
    asButton: false,
    href: '',
    note: '',
  })
  state.selectedCardId = id
}

export function removeCard(id: string): void {
  const i = state.cards.findIndex((c) => c.id === id)
  if (i >= 0) state.cards.splice(i, 1)
  if (state.selectedCardId === id) state.selectedCardId = null
}

export function moveCard(id: string, dir: -1 | 1): void {
  const i = state.cards.findIndex((c) => c.id === id)
  const j = i + dir
  if (i < 0 || j < 0 || j >= state.cards.length) return
  const [item] = state.cards.splice(i, 1)
  state.cards.splice(j, 0, item)
}

/** 删除素材：引用它的卡片保留并转为“引用不存在”，用于演示该问题 */
export function removeAsset(id: string): void {
  state.assets = state.assets.filter((a) => a.id !== id)
}

export function saveBaseline(): void {
  state.baseline = {
    savedAt: Date.now(),
    entries: transcript.value.map((e) => ({
      key: e.key,
      spoken: e.spoken,
      cardId: e.cardId,
      role: e.role,
      source: e.source,
    })),
    cardTitles: Object.fromEntries(state.cards.map((c) => [c.id, c.title])),
  }
}

export function clearBaseline(): void {
  state.baseline = null
}

export function resetAll(): void {
  state.assets = structuredClone(INITIAL_ASSETS)
  state.cards = structuredClone(INITIAL_CARDS)
  state.baseline = null
  state.selectedCardId = null
}
