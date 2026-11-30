import { RUBBINGS, SITES, ERA_ORDER } from './data'
import type {
  FacetOption,
  Facets,
  Filters,
  Rubbing,
  RubbingRow,
  SourceVersion,
  TextHit,
} from './types'

export const PAGE_SIZE = 6

/** □ 表示一个缺字（匹配任意单字）；* 匹配任意长度，方便演示 */
const WILDCARD_SINGLE = '□'

function escapeRegExp(input: string): string {
  return input.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** 把含 □ / * 的查询片段编译成正则 */
function tokenToRegExp(token: string): RegExp {
  const pattern = token
    .split('')
    .map((ch) => {
      if (ch === WILDCARD_SINGLE) return '.'
      if (ch === '*' || ch === '＊') return '.*'
      return escapeRegExp(ch)
    })
    .join('')
  return new RegExp(pattern, 'g')
}

/** 切分查询词：空白分隔，多词为「且」关系 */
export function tokenize(text: string): string[] {
  return text.trim().split(/\s+/).filter(Boolean)
}

interface FieldSpec {
  field: TextHit['field']
  text: string
  altNote?: string
}

function versionFields(v: SourceVersion): FieldSpec[] {
  const fields: FieldSpec[] = [{ field: 'title', text: v.title }]
  for (const ins of v.inscriptions) {
    fields.push({ field: 'inscription', text: ins.text })
    if (ins.altText) {
      fields.push({ field: 'altInscription', text: ins.altText, altNote: ins.altNote })
    }
  }
  return fields
}

function matchField(pattern: RegExp, text: string): Array<{ start: number; end: number }> {
  pattern.lastIndex = 0
  const out: Array<{ start: number; end: number }> = []
  let m: RegExpExecArray | null
  while ((m = pattern.exec(text)) !== null) {
    out.push({ start: m.index, end: m.index + m[0].length })
    if (m[0].length === 0) pattern.lastIndex += 1
  }
  return out
}

/** 把数据集中的拓片展开成列表行：merged 合成一行，uncertain/single 每个版本一行 */
export function buildAllRows(): RubbingRow[] {
  const rows: RubbingRow[] = []
  for (const rubbing of RUBBINGS) {
    if (rubbing.relation === 'merged') {
      rows.push({ rowId: rubbing.id, rubbing, pinnedVersion: null, hits: [] })
    } else {
      for (const v of rubbing.versions) {
        rows.push({ rowId: `${rubbing.id}::${v.source}`, rubbing, pinnedVersion: v, hits: [] })
      }
    }
  }
  return rows
}

function rowMatchesText(row: RubbingRow, tokens: string[]): { ok: boolean; hits: TextHit[] } {
  if (tokens.length === 0) return { ok: true, hits: [] }
  const allHits: TextHit[] = []
  for (const token of tokens) {
    const pattern = tokenToRegExp(token)
    let tokenMatched = false
    for (const v of row.rubbing.versions) {
      for (const f of versionFields(v)) {
        for (const range of matchField(pattern, f.text)) {
          tokenMatched = true
          allHits.push({
            field: f.field,
            sourceText: f.text,
            start: range.start,
            end: range.end,
            query: token,
            altNote: f.altNote,
            source: v.source,
            catalogNo: v.catalogNo,
          })
        }
      }
    }
    if (!tokenMatched) return { ok: false, hits: [] }
  }
  return { ok: true, hits: allHits }
}

function rowPassesFacets(row: RubbingRow, filters: Filters): boolean {
  if (filters.eras.length > 0 && !filters.eras.includes(row.rubbing.era)) return false
  if (filters.sites.length > 0 && !filters.sites.includes(row.rubbing.siteId)) return false
  return true
}

/** 按条件过滤，返回带命中解释的行 */
export function filterRows(filters: Filters): RubbingRow[] {
  const tokens = tokenize(filters.text)
  const out: RubbingRow[] = []
  for (const row of buildAllRows()) {
    if (!rowPassesFacets(row, filters)) continue
    const { ok, hits } = rowMatchesText(row, tokens)
    if (ok) out.push({ ...row, hits })
  }
  return out
}

function countWith(filters: Filters, patch: Partial<Filters>): number {
  return filterRows({ ...filters, ...patch }).length
}

/**
 * 计算各筛选项的「再选一项会多/少多少结果」。
 * 计数始终尊重另一个维度与当前文本条件；同维度多选时按「切换这一项」投影。
 */
export function buildFacets(filters: Filters): Facets {
  const total = countWith(filters, {})

  const eras: FacetOption[] = ERA_ORDER.map((era) => {
    const selected = filters.eras.includes(era)
    const projected = selected
      ? filters.eras.filter((e) => e !== era)
      : [...filters.eras, era]
    const count = countWith(filters, { eras: projected })
    return {
      value: era,
      label: era,
      count,
      selected,
      delta: count - total,
    }
  })

  const sites: FacetOption[] = SITES.map((site) => {
    const selected = filters.sites.includes(site.id)
    const projected = selected
      ? filters.sites.filter((id) => id !== site.id)
      : [...filters.sites, site.id]
    const count = countWith(filters, { sites: projected })
    return {
      value: site.id,
      label: site.name,
      subLabel: site.region,
      count,
      selected,
      delta: count - total,
    }
  })

  return { eras, sites, total }
}

export function paginate(rows: RubbingRow[], page: number): RubbingRow[] {
  const start = (page - 1) * PAGE_SIZE
  return rows.slice(start, start + PAGE_SIZE)
}

export function pageCount(total: number): number {
  return Math.max(1, Math.ceil(total / PAGE_SIZE))
}

export function siteName(siteId: string): string {
  return SITES.find((s) => s.id === siteId)?.name ?? siteId
}

export function siteRegion(siteId: string): string {
  return SITES.find((s) => s.id === siteId)?.region ?? ''
}

export function defaultFilters(): Filters {
  return { text: '', eras: [], sites: [] }
}

/** 条件序列化到 URL hash（q/era/site） */
export function encodeFilters(filters: Filters): string {
  const params = new URLSearchParams()
  if (filters.text.trim()) params.set('q', filters.text.trim())
  for (const e of filters.eras) params.append('era', e)
  for (const s of filters.sites) params.append('site', s)
  return params.toString()
}

export function decodeFilters(hash: string): Filters {
  const query = hash.startsWith('#') ? hash.slice(1) : hash
  const params = new URLSearchParams(query)
  const validEras = new Set(ERA_ORDER)
  const validSites = new Set(SITES.map((s) => s.id))
  return {
    text: params.get('q') ?? '',
    eras: params.getAll('era').filter((e) => validEras.has(e)),
    sites: params.getAll('site').filter((s) => validSites.has(s)),
  }
}

/** 判断某行在给定条件下为何不命中，用于暂存区提示 */
export function explainExclusion(row: RubbingRow, filters: Filters): string[] {
  const reasons: string[] = []
  const r: Rubbing = row.rubbing
  if (filters.eras.length > 0 && !filters.eras.includes(r.era)) {
    reasons.push(`年代「${r.era}」不在当前所选年代内`)
  }
  if (filters.sites.length > 0 && !filters.sites.includes(r.siteId)) {
    reasons.push(`出土地「${siteName(r.siteId)}（${siteRegion(r.siteId)}）」不在当前所选地点内`)
  }
  const tokens = tokenize(filters.text)
  if (tokens.length > 0) {
    const { ok } = rowMatchesText(row, tokens)
    if (!ok) reasons.push(`题字/标题中找不到全部查询词：${tokens.join('、')}`)
  }
  return reasons
}
