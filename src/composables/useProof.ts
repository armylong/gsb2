import { computed, ref, shallowRef, watch } from 'vue'
import { tokenize, indexTokens } from '../engine/tokenize'
import { makeMeasure, clearMeasureCache } from '../engine/measure'
import { layout, criticalWidth } from '../engine/layout'
import { firstPushed } from '../engine/compare'
import { SAMPLES } from '../engine/samples'
import type { LayoutResult, OverrideMap, WordToken } from '../engine/types'

const WIDE_MIN = 120
const NARROW_MIN = 70
const COLUMN_MAX = 720

export function useProof() {
  const source = ref(SAMPLES[0].text)
  const fontSize = ref(16)
  const wideWidth = ref(360)
  const narrowWidth = ref(180)
  const overrides = ref<OverrideMap>({})

  // 选中状态：token id、行 id（`栏key:行id`）
  const selectedTokenId = ref<string | null>(null)
  const selectedLineKey = ref<string | null>(null)
  /** 源文光标所在偏移，用于从原文定位词 */
  const cursorOffset = ref(0)
  const activeSample = ref(0)

  const tokens = computed(() => tokenize(source.value, overrides.value))
  const tokenMap = computed(() => indexTokens(tokens.value))
  const words = computed(() => tokens.value.filter((t): t is WordToken => t.kind === 'word'))

  const measure = shallowRef(makeMeasure(fontSize.value))
  watch(fontSize, (px) => {
    clearMeasureCache()
    measure.value = makeMeasure(px)
  })

  const wideLayout = computed<LayoutResult>(() =>
    layout(tokens.value, wideWidth.value, fontSize.value, measure.value),
  )
  const narrowLayout = computed<LayoutResult>(() =>
    layout(tokens.value, narrowWidth.value, fontSize.value, measure.value),
  )

  const wideCritical = computed(() =>
    criticalWidth(tokens.value, fontSize.value, measure.value, COLUMN_MAX),
  )
  const narrowCritical = computed(() => wideCritical.value)

  const pushDiff = computed(() => firstPushed(wideLayout.value, narrowLayout.value))

  const selectedToken = computed<WordToken | null>(() =>
    selectedTokenId.value ? tokenMap.value.get(selectedTokenId.value) ?? null : null,
  )

  function overrideKey(t: WordToken): string {
    return `${t.text}#${t.occurrence}`
  }

  function overrideOf(t: WordToken): number[] | undefined {
    return overrides.value[overrideKey(t)]
  }

  /** 同形词的全部出现（单独调一处时，确认其他出现仍走原规则） */
  function siblingsOf(t: WordToken): WordToken[] {
    return words.value.filter((w) => w.text === t.text)
  }

  function setCustomBreaks(t: WordToken, indices: number[]): void {
    const next = { ...overrides.value, [overrideKey(t)]: [...indices].sort((a, b) => a - b) }
    overrides.value = next
  }

  function resetOverride(t: WordToken): void {
    const next = { ...overrides.value }
    delete next[overrideKey(t)]
    overrides.value = next
  }

  /** 选源文中某个偏移所在的词 */
  function selectOffset(offset: number): void {
    cursorOffset.value = offset
    const hit = words.value.find((w) => offset >= w.start && offset < w.end)
    selectedTokenId.value = hit ? hit.id : selectedTokenId.value
  }

  function selectToken(id: string): void {
    selectedTokenId.value = id
    const t = tokenMap.value.get(id)
    if (t) cursorOffset.value = t.start
  }

  function selectLine(lineKey: string): void {
    selectedLineKey.value = lineKey
  }

  function loadSample(i: number): void {
    source.value = SAMPLES[i].text
    activeSample.value = i
    overrides.value = {}
    selectedTokenId.value = null
    selectedLineKey.value = null
  }

  return {
    // 状态
    source,
    fontSize,
    wideWidth,
    narrowWidth,
    overrides,
    selectedTokenId,
    selectedLineKey,
    cursorOffset,
    activeSample,
    // 派生
    tokens,
    tokenMap,
    words,
    wideLayout,
    narrowLayout,
    wideCritical,
    narrowCritical,
    pushDiff,
    selectedToken,
    // 常量
    WIDE_MIN,
    NARROW_MIN,
    COLUMN_MAX,
    samples: SAMPLES,
    // 动作
    overrideKey,
    overrideOf,
    siblingsOf,
    setCustomBreaks,
    resetOverride,
    selectOffset,
    selectToken,
    selectLine,
    loadSample,
  }
}

export type ProofStore = ReturnType<typeof useProof>
