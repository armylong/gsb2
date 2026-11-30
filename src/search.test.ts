import { describe, expect, it } from 'vitest'
import {
  buildAllRows,
  buildFacets,
  decodeFilters,
  defaultFilters,
  encodeFilters,
  explainExclusion,
  filterRows,
  tokenize,
} from './search'

describe('tokenize', () => {
  it('按空白切词并忽略空串', () => {
    expect(tokenize('造像  题记 ')).toEqual(['造像', '题记'])
    expect(tokenize('   ')).toEqual([])
  })
})

describe('缺字通配', () => {
  it('□ 匹配任意单个字符', () => {
    const rows = filterRows({ text: '凤□三年', eras: [], sites: [] })
    expect(rows.some((r) => r.rubbing.id === 'R-0003')).toBe(true)
  })

  it('缺字查询会生成带区间的命中解释', () => {
    const rows = filterRows({ text: '凤□三年', eras: [], sites: [] })
    const row = rows.find((r) => r.rubbing.id === 'R-0003')!
    expect(row.hits.length).toBeGreaterThan(0)
    expect(row.hits[0].query).toBe('凤□三年')
    expect(row.hits[0].end - row.hits[0].start).toBe(4)
  })

  it('通配不能跨字符数乱配：四字查询不命中三字片段', () => {
    const rows = filterRows({ text: '凤□□三年', eras: [], sites: [] })
    expect(rows.some((r) => r.rubbing.id === 'R-0003')).toBe(false)
  })
})

describe('两种读法', () => {
  it('主读法没有的词可由异读命中，并标注 altInscription', () => {
    const rows = filterRows({ text: '道生', eras: [], sites: [] })
    const row = rows.find((r) => r.rubbing.id === 'R-0007')!
    expect(row).toBeTruthy()
    expect(row.hits.some((h) => h.field === 'altInscription')).toBe(true)
    expect(row.hits.every((h) => h.field !== 'inscription')).toBe(true)
  })

  it('主读法里的词走 inscription 命中', () => {
    const rows = filterRows({ text: '供养', eras: [], sites: [] })
    const row = rows.find((r) => r.rubbing.id === 'R-0007')!
    expect(row.hits.some((h) => h.field === 'inscription')).toBe(true)
  })

  it('标题半句也可命中', () => {
    const rows = filterRows({ text: '造像', eras: [], sites: [] })
    const titles = rows.flatMap((r) => r.hits.filter((h) => h.field === 'title'))
    expect(titles.length).toBeGreaterThan(0)
  })
})

describe('行合并与未确认配对', () => {
  it('merged 记录只产生一行，uncertain 各自成行', () => {
    const rows = buildAllRows()
    const merged = rows.filter((r) => r.rubbing.id === 'R-0010')
    expect(merged).toHaveLength(1)
    expect(merged[0].pinnedVersion).toBeNull()

    const uncertain = rows.filter((r) => ['R-0011', 'R-0012'].includes(r.rubbing.id))
    expect(uncertain).toHaveLength(2)
  })

  it('合并行可被任一来源版字段命中', () => {
    const rows = filterRows({ text: '建幢', eras: [], sites: [] })
    expect(rows.some((r) => r.rubbing.id === 'R-0010')).toBe(true)
  })
})

describe('多词且关系与 facet', () => {
  it('空格分隔的多个词必须同时命中', () => {
    const both = filterRows({ text: '造像 题记', eras: [], sites: [] })
    const one = filterRows({ text: '造像', eras: [], sites: [] })
    expect(both.length).toBeLessThanOrEqual(one.length)
    for (const row of both) {
      const queries = new Set(row.hits.map((h) => h.query))
      expect(queries.has('造像')).toBe(true)
      expect(queries.has('题记')).toBe(true)
    }
  })

  it('年代 facet 的 delta 等于切换该年代后的结果数差', () => {
    const base = defaultFilters()
    const facets = buildFacets(base)
    const total = facets.total
    const tang = facets.eras.find((f) => f.value === '唐')!
    expect(tang.selected).toBe(false)
    const withTang = filterRows({ ...base, eras: ['唐'] }).length
    expect(total + tang.delta).toBe(withTang)
  })

  it('已选中的 facet，delta 表示取消后的增减', () => {
    const filters: ReturnType<typeof defaultFilters> = { text: '', eras: ['唐'], sites: [] }
    const facets = buildFacets(filters)
    const tang = facets.eras.find((f) => f.value === '唐')!
    expect(tang.selected).toBe(true)
    const withoutTang = filterRows(defaultFilters()).length
    expect(facets.total + tang.delta).toBe(withoutTang)
  })

  it('同名地点两个 siteId 独立计数、可同时选', () => {
    const facets = buildFacets(defaultFilters())
    const longmen = facets.sites.filter((s) => s.label === '龙门镇')
    expect(longmen).toHaveLength(2)
    const rows = filterRows({ text: '', eras: [], sites: ['site-longmen-hd', 'site-longmen-jn'] })
    expect(rows.every((r) => r.rubbing.siteId.startsWith('site-longmen'))).toBe(true)
  })
})

describe('暂存排除解释', () => {
  it('说明某行为什么不在当前结果里', () => {
    const row = buildAllRows().find((r) => r.rubbing.id === 'R-0001')!
    const reasons = explainExclusion(row, { text: '不存在的词XYZ', eras: ['清'], sites: ['site-yunju'] })
    expect(reasons.length).toBe(3)
    expect(reasons.some((r) => r.includes('年代'))).toBe(true)
    expect(reasons.some((r) => r.includes('出土地'))).toBe(true)
    expect(reasons.some((r) => r.includes('题字'))).toBe(true)
  })
})

describe('条件编解码', () => {
  it('往返一致且丢弃非法值', () => {
    const filters = { text: '凤□三年', eras: ['唐', '火星纪'], sites: ['site-yunju', 'site-404'] }
    const encoded = encodeFilters(filters)
    const decoded = decodeFilters(encoded)
    expect(decoded.text).toBe('凤□三年')
    expect(decoded.eras).toEqual(['唐'])
    expect(decoded.sites).toEqual(['site-yunju'])
  })

  it('空条件编码为空串', () => {
    expect(encodeFilters(defaultFilters())).toBe('')
  })
})
