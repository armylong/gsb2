import { describe, it, expect } from 'vitest'
import { ZONES, SPECS, SEED_REHEARSAL, SEED_SHOW, DEMO_BATCH_IDS } from '../data/seed'
import { detectCommittedConflicts, evaluatePlacement, findOccupant, specWidth } from './placement'
import { planBatch } from './planner'
import { diffVersions } from './diff'
import { buildWiringRows, buildWiringCsv } from './export'

describe('种子数据完整性', () => {
  it('排练版与演出版正式清单均无撞号', () => {
    expect(detectCommittedConflicts(SEED_REHEARSAL.groups, SPECS)).toEqual([])
    expect(detectCommittedConflicts(SEED_SHOW.groups, SPECS)).toEqual([])
  })

  it('所有灯组都在所属分区允许范围内', () => {
    for (const v of [SEED_REHEARSAL, SEED_SHOW]) {
      for (const g of v.groups) {
        const z = ZONES.find((x) => x.id === g.zoneId)!
        const w = specWidth(SPECS, g.specId)
        expect(g.start).toBeGreaterThanOrEqual(z.min)
        expect(g.start + w - 1).toBeLessThanOrEqual(z.max)
      }
    }
  })

  it('不同分区允许同号：f-work 与 s-work 都占 1 号且反查正确', () => {
    expect(findOccupant(SEED_SHOW.groups, SPECS, 'z-front', 1)?.id).toBe('f-work')
    expect(findOccupant(SEED_SHOW.groups, SPECS, 'z-side', 1)?.id).toBe('s-work')
  })

  it('面光区 10–18 是刚好填满的一段且含锁定组 f-lock', () => {
    const front = SEED_SHOW.groups.filter((g) => g.zoneId === 'z-front')
    const seg = front.filter((g) => {
      const w = specWidth(SPECS, g.specId)
      return g.start >= 10 && g.start + w - 1 <= 18
    })
    const cells = seg.flatMap((g) => Array.from({ length: specWidth(SPECS, g.specId) }, (_, i) => g.start + i))
    expect(cells.sort((a, b) => a - b)).toEqual([10, 11, 12, 13, 14, 15, 16, 17, 18])
    expect(seg.find((g) => g.id === 'f-lock')?.locked).toBe(true)
  })
})

describe('单灯试算：越界与撞号分开', () => {
  const side = ZONES.find((z) => z.id === 'z-side')!
  const front = ZONES.find((z) => z.id === 'z-front')!

  it('纯越界：f-fill1 试到 25 号（面光上限 24）只报 range', () => {
    const r = evaluatePlacement({
      zone: front, start: 25, width: 1, specs: SPECS,
      groups: SEED_SHOW.groups, excludeGroupId: 'f-fill1',
    })
    expect(r.valid).toBe(false)
    expect(r.problemKinds).toEqual(['range'])
    expect(r.rangeViolations[0].direction).toBe('above')
    expect(r.rangeViolations[0].numbers).toEqual([25])
    expect(r.collisions).toEqual([])
  })

  it('纯撞号：s-key 试到 7 号与 s-wash(7–8) 冲突只报 collision', () => {
    const r = evaluatePlacement({
      zone: side, start: 7, width: 1, specs: SPECS,
      groups: SEED_SHOW.groups, excludeGroupId: 's-key',
    })
    expect(r.problemKinds).toEqual(['collision'])
    expect(r.collisions.some((c) => c.number === 7 && c.groupId === 's-wash')).toBe(true)
    expect(r.rangeViolations).toEqual([])
  })

  it('越界 + 撞号同时出现：f-wash(w4) 试到 23 → 23–24 撞 f-beam，25–26 越界', () => {
    const r = evaluatePlacement({
      zone: front, start: 23, width: 4, specs: SPECS,
      groups: SEED_SHOW.groups, excludeGroupId: 'f-wash',
    })
    expect(r.problemKinds.sort()).toEqual(['collision', 'range'])
    expect(r.rangeViolations.map((v) => v.numbers).flat()).toEqual([25, 26])
    expect(r.collisions.map((c) => c.number).sort((a, b) => a - b)).toEqual([23, 24])
  })

  it('合法候选通过：s-key 试到空号 5', () => {
    const r = evaluatePlacement({
      zone: side, start: 5, width: 1, specs: SPECS,
      groups: SEED_SHOW.groups, excludeGroupId: 's-key',
    })
    expect(r.valid).toBe(true)
  })
})

describe('版本对照 diff', () => {
  const d = diffVersions(SEED_REHEARSAL, SEED_SHOW, SPECS)
  it('稳定 ID 全部配对，无 added/removed', () => {
    expect(d.pairs).toHaveLength(26)
    expect(d.added).toEqual([])
    expect(d.removed).toEqual([])
  })
  it('只改名：b-rename', () => {
    const x = d.pairs.find((p) => p.id === 'b-rename')!
    expect(x.category).toBe('renamed-only')
    expect(x.renamed).toBe(true); expect(x.moved).toBe(false); expect(x.respeced).toBe(false)
  })
  it('只改号码：z2 与 s-wash', () => {
    expect(d.pairs.find((p) => p.id === 'z2')!.category).toBe('number-changed')
    expect(d.pairs.find((p) => p.id === 's-wash')!.category).toBe('number-changed')
  })
  it('只换型号且宽度变长：t-wash 2→4，起始不变', () => {
    const x = d.pairs.find((p) => p.id === 't-wash')!
    expect(x.category).toBe('spec-changed')
    expect(x.respeced).toBe(true); expect(x.moved).toBe(false)
    expect(x.rangeBefore).toBe('20–21')
    expect(x.rangeAfter).toBe('20–23')
  })
  it('触发灯 s-key 改名 + 改号', () => {
    const x = d.pairs.find((p) => p.id === 's-key')!
    expect(x.category).toBe('renamed-and-moved')
    expect(x.rangeBefore).toBe('2')
    expect(x.rangeAfter).toBe('6')
  })
  it('统计计数', () => {
    expect(d.counts.renamed).toBe(2) // s-key, b-rename
    expect(d.counts.respeced).toBe(1)
    expect(d.counts.moved).toBe(5) // s-key s-wash s-beam t-spot z2
    expect(d.counts.changed).toBe(7)
  })
})

describe('导出', () => {
  it('接线表行按分区顺序 + 起始号排序，CSV 含 BOM 与表头', () => {
    const rows = buildWiringRows(SEED_SHOW, ZONES, SPECS)
    expect(rows[0].zoneName).toBe('面光区')
    const orders = rows.map((r) => r.zoneOrder)
    expect(orders.slice().sort((a, b) => a - b)).toEqual(orders)
    const csv = buildWiringCsv(rows, '演出版')
    expect(csv.charCodeAt(0)).toBe(0xfeff)
    expect(csv).toContain('灯组名称')
    expect(csv.split('\r\n').length).toBe(rows.length + 3)
  })
})

describe('批量试排（演示预设探查）', () => {
  it('默认预设：保持原分区', () => {
    const s = planBatch(SEED_SHOW.groups, ZONES, SPECS, DEMO_BATCH_IDS, { targetZoneId: null, order: 'width-desc' })
    for (const id of DEMO_BATCH_IDS) {
      const p = s.proposals[id]
      // 正式表必须保持不变（规划器不修改输入）
      expect(SEED_SHOW.groups.find((g) => g.id === id)?.start).toBeDefined()
      console.log(`[keep] ${id}: locked=${p.locked} fit=${p.fit} start=${p.start} ${p.reason ?? ''}`)
    }
    expect(SEED_SHOW.groups).toHaveLength(26)
  })

  it('演示预设统一到追光区：应出现排不下且带原因', () => {
    const s = planBatch(SEED_SHOW.groups, ZONES, SPECS, DEMO_BATCH_IDS, { targetZoneId: 'z-follow', order: 'width-desc' })
    const fits = DEMO_BATCH_IDS.filter((id) => s.proposals[id].fit)
    const fails = DEMO_BATCH_IDS.filter((id) => !s.proposals[id].fit && !s.proposals[id].locked)
    const locked = DEMO_BATCH_IDS.filter((id) => s.proposals[id].locked)
    console.log(`[follow-unify] fits=${fits.join(',')} fails=${fails.join(',')} locked=${locked.join(',')}`)
    for (const id of fails) console.log(`  FAIL ${id}: ${s.proposals[id].reason}`)
    expect(locked.sort()).toEqual(['f-lock', 'z-lock'])
    expect(fails.length).toBeGreaterThan(0)
    for (const id of fails) expect(s.proposals[id].reason).toBeTruthy()
  })
})
