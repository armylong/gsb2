import { describe, expect, it } from 'vitest'
import {
  compareSpecimen,
  dedupeById,
  resolveAnchor,
  slicePage,
  sortRecords,
  totalPages,
  type AnchorSnapshot,
  type Specimen,
} from './catalog'
import { generateSeedSpecimens, LONG_SAMPLE_IDS } from '../data/specimens'

function anchorOf(item: Specimen, sort: 'code' | 'name' = 'code'): AnchorSnapshot {
  return {
    id: item.id,
    name: item.name,
    code: item.code,
    nameKey: item.nameKey,
    sort,
    viewportTop: 220,
    page: 1,
    epoch: 0,
    clickedAt: 0,
  }
}

describe('虚构数据生成', () => {
  const records = generateSeedSpecimens()

  it('生成 300 条且 id / code 唯一', () => {
    expect(records).toHaveLength(300)
    expect(new Set(records.map((r) => r.id)).size).toBe(300)
    expect(new Set(records.map((r) => r.code)).size).toBe(300)
  })

  it('包含两条带超长追溯码的窄屏长说明样例', () => {
    for (const id of LONG_SAMPLE_IDS) {
      const item = records.find((r) => r.id === id)
      expect(item).toBeTruthy()
      expect(item?.description).toContain('TRACE')
      expect(item?.description.length).toBeGreaterThan(300)
      expect(item?.tags).toContain('窄屏长说明样例')
    }
  })
})

describe('排序与分页', () => {
  const records = generateSeedSpecimens()

  it('编号序以 TL-0001 开头，名称序与编号序明显不同', () => {
    const byCode = sortRecords(records, 'code')
    const byName = sortRecords(records, 'name')
    expect(byCode[0].code).toBe('TL-0001')
    expect(byCode[0].id).toBe('sp-0001')
    expect(byName[0].id).not.toBe(byCode[0].id)
    const codeOrderIds = byCode.map((r) => r.id).join(',')
    const nameOrderIds = byName.map((r) => r.id).join(',')
    expect(nameOrderIds).not.toBe(codeOrderIds)
  })

  it('比较器稳定且两种排序自洽', () => {
    const a = records[10]
    const b = records[20]
    expect(compareSpecimen(a, b, 'code')).toBeLessThan(0) // TL-0011 < TL-0021
    const sortedName = sortRecords(records, 'name')
    for (let i = 1; i < sortedName.length; i += 1) {
      expect(compareSpecimen(sortedName[i - 1], sortedName[i], 'name')).toBeLessThanOrEqual(0)
    }
  })

  it('分页切片与总页数正确（每页 12 条 → 25 页）', () => {
    expect(totalPages(300, 12)).toBe(25)
    expect(slicePage(records, 6, 12).map((r) => r.id)).toEqual(
      records.slice(60, 72).map((r) => r.id),
    )
  })

  it('dedupeById 按稳定 id 去重且保留首次顺序', () => {
    const [a, b] = records
    const merged = dedupeById([a, b, a, b, records[5]])
    expect(merged.map((r) => r.id)).toEqual([a.id, b.id, records[5].id])
  })
})

describe('resolveAnchor 返回定位', () => {
  const records = generateSeedSpecimens()

  it('记录仍存在时，在新排序中解析出它自己的页', () => {
    const target = records.find((r) => r.id === 'sp-0065')!
    const resolved = resolveAnchor(records, anchorOf(target, 'code'), 'name', 12)
    expect(resolved.status).toBe('found')
    expect(resolved.target.id).toBe('sp-0065')
    const ordered = sortRecords(records, 'name')
    const index = ordered.findIndex((r) => r.id === 'sp-0065')
    expect(resolved.page).toBe(Math.floor(index / 12) + 1)
    expect(resolved.indexInPage).toBe(index % 12)
  })

  it('锚点记录被删除时，编号序下定位到紧邻的后一条', () => {
    const deleted = records.find((r) => r.id === 'sp-0065')!
    const survivors = records.filter((r) => r.id !== 'sp-0065')
    const resolved = resolveAnchor(survivors, anchorOf(deleted, 'code'), 'code', 12)
    expect(resolved.status).toBe('deleted')
    expect(resolved.target.id).toBe('sp-0066')
    expect(resolved.neighborDirection).toBe('next')
    expect(resolved.page).toBe(Math.floor(64 / 12) + 1) // sp-0066 在幸存者中 index 64
  })

  it('删除的是第一条时退到前一条邻居（此处即第二条）', () => {
    const deleted = records.find((r) => r.id === 'sp-0001')!
    const survivors = records.filter((r) => r.id !== 'sp-0001')
    const resolved = resolveAnchor(survivors, anchorOf(deleted, 'code'), 'code', 12)
    expect(resolved.status).toBe('deleted')
    expect(resolved.target.id).toBe('sp-0002')
    expect(['next', 'same-only']).toContain(resolved.neighborDirection ?? '')
  })

  it('换排序且记录被删时，按新排序键找到最近存活项', () => {
    const deleted = records.find((r) => r.id === 'sp-0100')!
    const survivors = records.filter((r) => r.id !== 'sp-0100')
    const resolved = resolveAnchor(survivors, anchorOf(deleted, 'code'), 'name', 12)
    expect(resolved.status).toBe('deleted')
    expect(resolved.target.id).not.toBe('sp-0100')
    const ordered = sortRecords(survivors, 'name')
    const idx = ordered.findIndex((r) => r.id === resolved.target.id)
    expect(resolved.page).toBe(Math.floor(idx / 12) + 1)
  })
})
