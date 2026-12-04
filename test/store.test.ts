import { describe, it, expect, beforeEach } from 'vitest'
import { useExposureStore } from '../src/lib/store'
import {
  TABLES,
  SAMPLES,
  entryId,
  comboExposure,
  labelOf,
  type DialType,
} from '../src/lib/exposure'

let store: ReturnType<typeof useExposureStore>

beforeEach(() => {
  store = useExposureStore()
})

describe('拨盘转动与档差读数', () => {
  it('转动快门记录档差、压入历史，并改变曝光读数', () => {
    const A = store.panels.A
    const before = comboExposure(A.combo)
    // 1/60 (idx24) → 1/30 (idx21)：放慢一档，+1 档光
    store.rotateDial(A, 'shutter', entryId('shutter', 21))
    expect(A.lastMove?.type).toBe('shutter')
    expect(A.lastMove?.delta).toBeCloseTo(1)
    expect(A.history.length).toBe(1)
    expect(comboExposure(A.combo) - before).toBeCloseTo(1)
  })

  it('目标曝光在首次调整时锚定，之后继续调整不再漂移', () => {
    const A = store.panels.A
    const anchor = comboExposure(A.combo)
    store.rotateDial(A, 'shutter', entryId('shutter', 21))
    expect(A.targetExposure).toBeCloseTo(anchor)
    store.rotateDial(A, 'aperture', entryId('aperture', 18))
    expect(A.targetExposure).toBeCloseTo(anchor)
  })

  it('参照锁定后任何修改都被拦截', () => {
    const A = store.panels.A
    store.toggleReferenceLock(A)
    const snapshot = { ...A.combo }
    store.rotateDial(A, 'iso', entryId('iso', 6))
    store.loadSample(A, 2)
    expect(A.combo).toEqual(snapshot)
  })
})

describe('锁定与真实有档组合建议', () => {
  it('锁住快门后给出等量曝光建议，采用后曝光回到目标', () => {
    const A = store.panels.A
    // 快门放慢两档（+2），锁住快门，让光圈/ISO 补回
    store.rotateDial(A, 'shutter', entryId('shutter', 18))
    store.toggleLock(A, 'shutter')
    const list = store.suggestions.value.A
    expect(list.length).toBeGreaterThan(0)
    const exact = list.find((s) => Math.abs(s.residual) < 1e-9)
    expect(exact).toBeDefined()
    store.applySuggestion(A, exact!)
    expect(Math.abs(comboExposure(A.combo) - A.targetExposure)).toBeLessThan(1e-9)
    // 快门保持锁定值不变
    expect(A.combo.shutter).toBe(entryId('shutter', 18))
  })

  it('稀疏表缺中间档时建议残差非零，并在顶到边界时给出剩余档数', () => {
    const A = store.panels.A
    // 切到稀疏表（所有当前值都是整档，可精确迁移）
    store.requestTableSwitch(A, 'sparseStops')
    store.confirmTableSwitch(A)
    expect(A.tableId).toBe('sparseStops')
    // 锁住快门；光圈与 ISO 放在中间档位，留出向暗端移动的空间
    store.toggleLock(A, 'shutter')
    store.rotateDial(A, 'aperture', entryId('aperture', 15)) // f/5.6
    store.rotateDial(A, 'iso', entryId('iso', 9)) // ISO800
    // 目标压到暗端之外：自由拨盘顶到 f/22 与 ISO100 后仍够不到
    A.targetExposure = comboExposure(A.combo) - 10
    const b = store.boundary.value.A
    expect(b).not.toBeNull()
    expect(Math.abs(b!.residual)).toBeGreaterThan(0)
    expect(b!.boundaries.sort()).toEqual(['aperture', 'iso'])
  })
})

describe('两套档位表切换与就近确认', () => {
  it('完整表中的 1/3 档切到稀疏表时弹出缺失映射并给两个就近候选', () => {
    const A = store.panels.A
    // 先在完整表把快门拨到 1/100 (idx26，1/3 档)
    store.rotateDial(A, 'shutter', entryId('shutter', 26))
    store.requestTableSwitch(A, 'sparseStops')
    const mapping = A.pendingSwitch
    expect(mapping).not.toBeNull()
    expect(mapping!.mappings.shutter.exact).toBe(false)
    const labels = mapping!.mappings.shutter.candidates.map((c) => c.label)
    expect(labels).toContain('1/60')
    expect(labels).toContain('1/125')
    // 光圈在稀疏表保留 1/3，标记 exact
    expect(mapping!.mappings.aperture.exact).toBe(true)
    const chosen = mapping!.mappings.shutter.candidates.find((c) => c.label === '1/125')!.id
    store.confirmTableSwitch(A, { shutter: chosen })
    expect(A.tableId).toBe('sparseStops')
    expect(A.combo.shutter).toBe(chosen)
    // 稀疏表里快门只剩整档
    expect(TABLES.sparseStops.dials.shutter.every((e) => e.isFullStop)).toBe(true)
  })

  it('取消换表保持原表原值', () => {
    const A = store.panels.A
    store.rotateDial(A, 'shutter', entryId('shutter', 26))
    store.requestTableSwitch(A, 'sparseStops')
    store.cancelTableSwitch(A)
    expect(A.tableId).toBe('fullThirds')
    expect(A.pendingSwitch).toBeNull()
    expect(A.combo.shutter).toBe(entryId('shutter', 26))
  })
})

describe('双相机参照对比与撤销', () => {
  it('锁住 A 作参照后，修改 B 能逐项解释补偿并回到原组合', () => {
    const A = store.panels.A
    const B = store.panels.B
    // 先把 B 对齐到与 A 相同的基准组合，孤立出“单步调整”的效果
    store.loadSample(B, 0)
    store.toggleReferenceLock(A)
    const originalB = { ...B.combo }
    // B 快门放慢一档（idx 24 → 21，+1 档光）
    const curShutterIdx = Number(B.combo.shutter.split(':')[1])
    store.rotateDial(B, 'shutter', entryId('shutter', curShutterIdx - 3))
    const cmp = store.compareSide('B')
    expect(cmp).not.toBeNull()
    expect(cmp!.refKey).toBe('A')
    const shutterPart = cmp!.parts.find((p) => p.type === 'shutter')!
    expect(shutterPart.delta).toBeCloseTo(1)
    expect(cmp!.total).toBeCloseTo(1)
    // 撤销回到原组合
    store.undo(B)
    expect(B.combo).toEqual(originalB)
    expect(store.compareSide('B')!.total).toBeCloseTo(0)
  })

  it('未锁参照时 compareSide 返回 null', () => {
    expect(store.compareSide('B')).toBeNull()
  })
})

describe('样例复现的确定性', () => {
  it('任意修改后从样例重来，组合与初始完全一致', () => {
    const A = store.panels.A
    store.rotateDial(A, 'iso', entryId('iso', 9))
    store.rotateDial(A, 'aperture', entryId('aperture', 3))
    store.loadSample(A, 0)
    expect(A.combo).toEqual({ ...SAMPLES[0].combo })
    expect(Math.abs(comboExposure(A.combo) - store.baseline)).toBeLessThan(1e-9)
  })

  it('五个样例两两等量曝光，且场景指标只由组合决定', () => {
    const base = comboExposure(SAMPLES[0].combo)
    for (const s of SAMPLES) {
      expect(Math.abs(comboExposure(s.combo) - base)).toBeLessThan(1e-9)
    }
    // 同一组合在两个面板上算出的标签一致
    store.loadSample(store.panels.A, 4)
    store.loadSample(store.panels.B, 4)
    const types: DialType[] = ['shutter', 'aperture', 'iso']
    for (const t of types) {
      expect(labelOf(t, store.panels.A.combo[t])).toBe(labelOf(t, store.panels.B.combo[t]))
    }
  })
})
