import { parseColor, toCss, type RGBA } from './color'

export type Mode = 'light' | 'dark'

export type TokenValue = { kind: 'color'; color: string } | { kind: 'ref'; ref: string }

export interface ThemeDef {
  id: string
  name: string
  /** 基础色：只能是字面颜色 */
  base: Record<string, string>
  /** 用途色默认值：字面颜色或引用另一项 */
  usage: Record<string, TokenValue>
  /** 普通 / 暗色各自可覆盖一部分用途色 */
  overrides: Record<Mode, Record<string, TokenValue>>
}

export type LayerLabel = '基础色' | '用途默认' | '普通覆盖' | '暗色覆盖' | '未知'

export interface ChainStep {
  token: string
  layer: LayerLabel
}

export interface ResolveError {
  kind: 'cycle' | 'missing' | 'badcolor'
  message: string
}

export interface TokenResolution {
  token: string
  rgba: RGBA | null
  css: string | null
  /** 取值链：从该用途一路到字面颜色所在的项 */
  chain: ChainStep[]
  error: ResolveError | null
}

export type ResMap = Record<Mode, Map<string, TokenResolution>>

export function cloneTheme(def: ThemeDef): ThemeDef {
  return structuredClone(def)
}

function layerOf(def: ThemeDef, mode: Mode, token: string): LayerLabel {
  if (token in def.overrides[mode]) return mode === 'light' ? '普通覆盖' : '暗色覆盖'
  if (token in def.usage) return '用途默认'
  if (token in def.base) return '基础色'
  return '未知'
}

function rawOf(def: ThemeDef, mode: Mode, token: string): TokenValue | null {
  if (token in def.overrides[mode]) return def.overrides[mode][token]
  if (token in def.usage) return def.usage[token]
  if (token in def.base) return { kind: 'color', color: def.base[token] }
  return null
}

/**
 * 解析某个模式下的全部 token。
 * 引用成环 / 引用不存在的项 / 颜色写错都会得到 error，
 * 错误沿引用链传播，因此「受影响的用途」就是所有带 error 的项。
 */
export function resolveTheme(def: ThemeDef, mode: Mode): Map<string, TokenResolution> {
  const memo = new Map<string, TokenResolution>()

  function resolve(token: string, stack: string[]): TokenResolution {
    // 先查环，再查缓存（缓存里可能有正在计算中的占位）
    const loopAt = stack.indexOf(token)
    if (loopAt >= 0) {
      const loop = [...stack.slice(loopAt), token]
      return {
        token,
        rgba: null,
        css: null,
        chain: loop.map((t) => ({ token: t, layer: layerOf(def, mode, t) })),
        error: { kind: 'cycle', message: `引用成环：${loop.join(' → ')}` },
      }
    }
    const cached = memo.get(token)
    if (cached) return cached

    const res: TokenResolution = { token, rgba: null, css: null, chain: [], error: null }
    memo.set(token, res)

    const raw = rawOf(def, mode, token)
    if (!raw) {
      res.chain = [{ token, layer: '未知' }]
      res.error = { kind: 'missing', message: `未找到「${token}」这一项` }
      return res
    }

    const self: ChainStep = { token, layer: layerOf(def, mode, token) }
    if (raw.kind === 'color') {
      const c = parseColor(raw.color)
      res.chain = [self]
      if (!c) {
        res.error = { kind: 'badcolor', message: `无法解析颜色「${raw.color}」` }
      } else {
        res.rgba = c
        res.css = toCss(c)
      }
      return res
    }

    const child = resolve(raw.ref, [...stack, token])
    res.chain = [self, ...child.chain]
    if (child.error) {
      res.error = child.error
    } else {
      res.rgba = child.rgba
      res.css = child.css
    }
    return res
  }

  const all = new Set<string>([
    ...Object.keys(def.base),
    ...Object.keys(def.usage),
    ...Object.keys(def.overrides[mode]),
  ])
  for (const t of all) resolve(t, [])
  return memo
}

export function resolveAll(def: ThemeDef): ResMap {
  return { light: resolveTheme(def, 'light'), dark: resolveTheme(def, 'dark') }
}
