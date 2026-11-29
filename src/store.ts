import { computed, reactive, ref, watchEffect } from 'vue'
import { colorKey, toCss, type RGBA } from './theme/color'
import {
  cloneTheme,
  resolveAll,
  type Mode,
  type ResMap,
  type ThemeDef,
  type TokenResolution,
  type TokenValue,
} from './theme/resolve'
import { presets } from './theme/presets'
import { fragments, walkFragment } from './fragments'

// ---------- 已确认主题 / 草稿 / 撤销 ----------

export const committed = ref<ThemeDef>(cloneTheme(presets[0]))
export const draft = ref<ThemeDef | null>(null)
export const undoStack = ref<ThemeDef[]>([])

export const committedRes = computed<ResMap>(() => resolveAll(committed.value))
export const draftRes = computed<ResMap | null>(() => (draft.value ? resolveAll(draft.value) : null))

/** 编辑器正在操作的主题（有草稿时是草稿） */
export const editing = computed<ThemeDef>(() => draft.value ?? committed.value)
export const editingRes = computed<ResMap>(() => draftRes.value ?? committedRes.value)

// ---------- 过期颜色缓存：解析失败时保留上一次能显示的颜色 ----------

export const lastGood = reactive<Record<Mode, Record<string, RGBA>>>({ light: {}, dark: {} })
export const staleTokens = reactive<Record<Mode, Set<string>>>({ light: new Set(), dark: new Set() })

watchEffect(() => {
  for (const mode of ['light', 'dark'] as Mode[]) {
    const res = committedRes.value[mode]
    for (const [token, r] of res) {
      if (r.rgba) {
        lastGood[mode][token] = r.rgba
        staleTokens[mode].delete(token)
      } else if (lastGood[mode][token]) {
        staleTokens[mode].add(token)
      }
    }
    // 被删除的 token 清出过期集合
    for (const token of [...staleTokens[mode]]) {
      if (!res.has(token) && !lastGood[mode][token]) staleTokens[mode].delete(token)
    }
  }
})

// ---------- 取色 ----------

export interface TokenDisplay {
  css: string
  rgba: RGBA | null
  stale: boolean
}

export function tokenDisplay(res: ResMap, mode: Mode, token: string): TokenDisplay {
  const r = res[mode].get(token)
  if (r && r.rgba) return { css: r.css!, rgba: r.rgba, stale: false }
  const lg = lastGood[mode][token]
  if (lg) return { css: toCss(lg), rgba: lg, stale: true }
  return { css: '#ff00ff', rgba: null, stale: true }
}

export function resolutionOf(res: ResMap, mode: Mode, token: string): TokenResolution | null {
  return res[mode].get(token) ?? null
}

// ---------- 预览列：每列可独立选来源（当前主题 / 草稿 / 内置主题）与模式 ----------

export interface ColumnConf {
  source: string // 'current' | 'draft' | preset id
  mode: Mode
}

export const columns = reactive<ColumnConf[]>([
  { source: 'current', mode: 'light' },
  { source: 'current', mode: 'dark' },
])

const presetResCache = new Map<string, ResMap>()

export function resFor(source: string): { res: ResMap; name: string } {
  if (source === 'draft') {
    return { res: draftRes.value ?? committedRes.value, name: `草稿 · ${draft.value?.name ?? ''}` }
  }
  if (source !== 'current') {
    const p = presets.find((x) => x.id === source)
    if (p) {
      let cached = presetResCache.get(p.id)
      if (!cached) {
        cached = resolveAll(p)
        presetResCache.set(p.id, cached)
      }
      return { res: cached, name: p.name }
    }
  }
  return { res: committedRes.value, name: committed.value.name }
}

// ---------- 编辑（全部先落在草稿上） ----------

export function ensureDraft(): ThemeDef {
  if (!draft.value) {
    draft.value = cloneTheme(committed.value)
    draft.value.name = `${committed.value.name}（修改中）`
  }
  return draft.value
}

export function editBase(key: string, color: string): void {
  ensureDraft().base[key] = color
}

export function editUsage(key: string, layer: 'default' | Mode, value: TokenValue | null): void {
  const d = ensureDraft()
  if (layer === 'default') {
    if (value) d.usage[key] = value
  } else if (value) {
    d.overrides[layer][key] = value
  } else {
    delete d.overrides[layer][key]
  }
}

export function applyDraft(): void {
  if (!draft.value) return
  undoStack.value.push(cloneTheme(committed.value))
  draft.value.name = draft.value.name.replace(/（修改中）$/, '')
  committed.value = draft.value
  draft.value = null
}

export function discardDraft(): void {
  draft.value = null
}

export function undo(): void {
  const prev = undoStack.value.pop()
  if (!prev) return
  committed.value = prev
  draft.value = null
}

export function loadPreset(id: string): void {
  const p = presets.find((x) => x.id === id)
  if (!p) return
  undoStack.value.push(cloneTheme(committed.value))
  committed.value = cloneTheme(p)
  draft.value = null
}

// ---------- 影响分析：草稿相对当前主题会改掉哪些预览位 ----------

export interface ColorSnap {
  css: string | null
  error: string | null
}

export interface TokenChange {
  token: string
  before: ColorSnap
  after: ColorSnap
  /** 受影响的预览位标签 */
  slots: string[]
}

function snapOf(res: ResMap, mode: Mode, token: string): ColorSnap {
  const r = res[mode].get(token)
  if (!r) return { css: null, error: '不存在' }
  if (r.error) return { css: null, error: r.error.message }
  return { css: r.css, error: null }
}

function snapKey(s: ColorSnap): string {
  return s.error ? `ERR:${s.error}` : (s.css ?? '∅')
}

/** token → 用到它的预览位 */
const tokenSlotIndex = computed<Map<string, string[]>>(() => {
  const map = new Map<string, Set<string>>()
  for (const f of fragments) {
    for (const e of walkFragment(f)) {
      const label = `${f.title} / ${e.label} · ${e.state}`
      if (!map.has(e.token)) map.set(e.token, new Set())
      map.get(e.token)!.add(label)
    }
  }
  return new Map([...map].map(([k, v]) => [k, [...v]]))
})

export const impact = computed<Record<Mode, TokenChange[]> | null>(() => {
  if (!draft.value || !draftRes.value) return null
  const dres = draftRes.value
  const out: Record<Mode, TokenChange[]> = { light: [], dark: [] }
  for (const mode of ['light', 'dark'] as Mode[]) {
    const tokens = new Set([...committedRes.value[mode].keys(), ...dres[mode].keys()])
    for (const token of tokens) {
      const before = snapOf(committedRes.value, mode, token)
      const after = snapOf(dres, mode, token)
      if (snapKey(before) !== snapKey(after)) {
        out[mode].push({ token, before, after, slots: tokenSlotIndex.value.get(token) ?? [] })
      }
    }
  }
  return out
})

/** 当前已确认主题里解析失败的用途（全局警示用） */
export const committedErrors = computed<Record<Mode, { token: string; message: string }[]>>(() => {
  const out: Record<Mode, { token: string; message: string }[]> = { light: [], dark: [] }
  for (const mode of ['light', 'dark'] as Mode[]) {
    for (const [token, r] of committedRes.value[mode]) {
      if (r.error) out[mode].push({ token, message: r.error.message })
    }
  }
  return out
})

// ---------- 内置示例 ----------

export type ExampleKind = 'contrast' | 'darkOnly' | 'cycle'

export function applyExample(kind: ExampleKind): void {
  const d = ensureDraft()
  if (kind === 'contrast') {
    // 把按钮背景改成浅灰，白色按钮文字立刻失去可读性
    d.usage['btn-bg'] = { kind: 'color', color: '#c8ccd4' }
  } else if (kind === 'darkOnly') {
    // 只在暗色下覆盖选中底色，普通模式完全不受影响
    d.overrides.dark['selected-bg'] = { kind: 'color', color: 'rgba(255, 214, 102, 0.30)' }
  } else {
    // 正文 ↔ 链接互相引用，打成环
    d.usage['text'] = { kind: 'ref', ref: 'link' }
    d.usage['link'] = { kind: 'ref', ref: 'text' }
  }
}

// ---------- 导出 / 导入（保留引用关系） ----------

export function exportJson(): string {
  return JSON.stringify(committed.value, null, 2)
}

export function importJson(text: string): string | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return 'JSON 解析失败'
  }
  const t = parsed as Partial<ThemeDef>
  if (!t || typeof t !== 'object' || !t.base || !t.usage) {
    return '缺少 base / usage 字段，不是有效的主题文件'
  }
  const def: ThemeDef = {
    id: typeof t.id === 'string' ? t.id : `imported-${Date.now()}`,
    name: typeof t.name === 'string' ? t.name : '导入的主题',
    base: { ...t.base },
    usage: { ...t.usage },
    overrides: {
      light: { ...(t.overrides?.light ?? {}) },
      dark: { ...(t.overrides?.dark ?? {}) },
    },
  }
  // 导入后先进入草稿，让用户在影响面板里确认
  draft.value = def
  return null
}

export { colorKey }
