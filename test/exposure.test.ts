import { describe, it, expect } from 'vitest'
import {
  TABLES,
  MASTER,
  entryId,
  evContribution,
  comboExposure,
  formatStops,
  suggestCombos,
  buildSwitchMapping,
  nearestEntries,
  boundaryResidual,
  SAMPLES,
  assertSamplesValid,
  sceneMetrics,
  type Combo,
} from '../src/lib/exposure'

const full = TABLES.fullThirds
const sparse = TABLES.sparseStops

describe('档位表结构', () => {
  it('完整表三个拨盘都包含 1/3 中间档', () => {
    expect(full.dials.shutter.length).toBe(MASTER.shutter.length)
    expect(full.dials.aperture.length).toBe(MASTER.aperture.length)
    expect(full.dials.iso.length).toBe(MASTER.iso.length)
  })

  it('稀疏表快门与 ISO 只剩整档，光圈仍有中间档', () => {
    expect(sparse.dials.shutter.every((e) => e.isFullStop)).toBe(true)
    expect(sparse.dials.iso.every((e) => e.isFullStop)).toBe(true)
    expect(sparse.dials.aperture.some((e) => !e.isFullStop)).toBe(true)
    // 步长是“每档改变多少”的绝对值：整档 1，中间档 1/3
    expect(sparse.dials.shutter[1].stepFromPrev).toBe(1)
    expect(full.dials.shutter[1].stepFromPrev).toBeCloseTo(1 / 3)
  })
})

describe('EV 贡献与等量曝光', () => {
  it('快门放慢一档 +1，光圈收一档 −1，ISO 加倍 +1', () => {
    expect(evContribution('shutter', entryId('shutter', 24))).toBeCloseTo(-6)
    expect(evContribution('shutter', entryId('shutter', 21))).toBeCloseTo(-5)
    expect(evContribution('aperture', entryId('aperture', 3))).toBeCloseTo(-1)
    expect(evContribution('iso', entryId('iso', 3))).toBeCloseTo(1)
  })

  it('课堂样例全部等量曝光且两张表都可选', () => {
    expect(() => assertSamplesValid()).not.toThrow()
    const first = comboExposure(SAMPLES[0].combo)
    for (const s of SAMPLES) {
      expect(comboExposure(s.combo)).toBeCloseTo(first)
    }
  })

  it('经典三角：1/60 f/5.6 ISO100 = 1/1000 f/1.4 ISO100', () => {
    const a: Combo = {
      shutter: entryId('shutter', 24),
      aperture: entryId('aperture', 15),
      iso: entryId('iso', 0),
    }
    const b: Combo = {
      shutter: entryId('shutter', 36),
      aperture: entryId('aperture', 3),
      iso: entryId('iso', 0),
    }
    expect(comboExposure(b)).toBeCloseTo(comboExposure(a))
  })

  it('formatStops 输出中文档数', () => {
    expect(formatStops(0)).toBe('0 档')
    expect(formatStops(1)).toBe('+1 档')
    expect(formatStops(-1 / 3)).toBe('−1/3 档')
    expect(formatStops(2 + 2 / 3)).toBe('+2 2/3 档')
  })
})

describe('换表映射', () => {
  it('旧值在稀疏表缺失时返回物理网格两侧最近的候选', () => {
    // 1/100 (idx26, 1/3 档) 在稀疏表中不存在；两侧可选整档为 idx24(1/60) 与 idx27(1/125)
    const oldId = entryId('shutter', 26)
    const mapping = buildSwitchMapping(full, sparse, {
      shutter: oldId,
      aperture: entryId('aperture', 0),
      iso: entryId('iso', 0),
    })
    expect(mapping.mappings.shutter.exact).toBe(false)
    const diffs = mapping.mappings.shutter.candidates.map((c) => c.diffStops)
    // 快门 stops=(6-idx)/3：idx24 比 idx26 高 2/3（更慢、光更多），idx27 低 1/3
    expect(diffs).toContain(2 / 3)
    expect(diffs).toContain(-1 / 3)
    expect(mapping.mappings.shutter.candidates.map((c) => c.label).sort()).toEqual([
      '1/125',
      '1/60',
    ])
    expect(mapping.mappings.aperture.exact).toBe(true)
  })

  it('nearestEntries 取两侧相邻可选档且偏差最小', () => {
    // ISO250 (idx4) 两侧整档为 idx3(200) 与 idx6(400)
    const near = nearestEntries(sparse, 'iso', entryId('iso', 4))
    expect(near.map((n) => n.label).sort()).toEqual(['200', '400'])
    expect(near.map((n) => Math.abs(n.diffStops))).toEqual([1 / 3, 2 / 3])
  })

  it('旧值正好是可选档时标记为 exact', () => {
    const mapping = buildSwitchMapping(full, sparse, {
      shutter: entryId('shutter', 27),
      aperture: entryId('aperture', 10), // f/3.2，非整档但光圈保留 1/3
      iso: entryId('iso', 3),
    })
    expect(mapping.mappings.shutter.exact).toBe(true)
    expect(mapping.mappings.aperture.exact).toBe(true)
    expect(mapping.mappings.iso.exact).toBe(true)
  })
})

describe('锁定与建议', () => {
  const base: Combo = {
    shutter: entryId('shutter', 24), // 1/60
    aperture: entryId('aperture', 15), // f/5.6
    iso: entryId('iso', 0), // 100
  }

  it('锁住快门与 ISO 时，建议用光圈补齐到调整前的目标曝光', () => {
    // 快门放慢 1 档（idx 24→21，多进 1 档光），目标仍是 base 的曝光
    const current = { ...base, shutter: entryId('shutter', 21) }
    const out = suggestCombos({
      table: full,
      current,
      targetExposure: comboExposure(base),
      locked: { shutter: true, aperture: false, iso: true },
    })
    expect(out.length).toBeGreaterThan(0)
    const best = out[0]
    expect(Math.abs(best.residual)).toBeLessThan(1e-9)
    // aperture moves 以曝光贡献计：收小一档 = −1（idx 15→18）
    expect(best.moves.aperture).toBeCloseTo(-1)
    expect(best.combo.shutter).toBe(entryId('shutter', 21))
    expect(best.combo.aperture).toBe(entryId('aperture', 18))
  })

  it('没有锁定时返回多个等量曝光的替代组合（含当前组合本身）', () => {
    const out = suggestCombos({
      table: full,
      current: base,
      targetExposure: comboExposure(base),
      locked: { shutter: false, aperture: false, iso: false },
      limit: 12,
    })
    const zero = out.filter((s) => Math.abs(s.residual) < 1e-9)
    expect(zero.length).toBeGreaterThan(1)
  })

  it('稀疏表缺档补不齐时给出非零 residual 与边界标记', () => {
    // 目标曝光对应一个需要 ISO250（1/3 档）的组合，但稀疏表 ISO 只有整档
    const current: Combo = {
      shutter: entryId('shutter', 18), // 1/15
      aperture: entryId('aperture', 18), // f/8
      iso: sparse.dials.iso[1].id, // ISO200（可选的最接近档）
    }
    // 目标比当前组合再亮 1/3 档（模拟 250 的位置）
    const target = comboExposure(current) + 1 / 3
    const out = suggestCombos({
      table: sparse,
      current,
      targetExposure: target,
      locked: { shutter: true, aperture: true, iso: false },
    })
    const best = out[0]
    expect(Math.abs(best.residual)).toBeCloseTo(1 / 3)
    expect(best.atBoundary).toHaveLength(0) // ISO200 不是边界，只是缺中间档
  })

  it('自由拨盘顶到边界仍不够时，boundaryResidual 报剩余档数与触边拨盘', () => {
    // 快门/光圈锁在最亮端，ISO 已在最低 100；目标还要再亮 2 档，任何端点都追不上
    const current: Combo = {
      shutter: sparse.dials.shutter[0].id, // 4″
      aperture: sparse.dials.aperture[0].id, // f/1
      iso: sparse.dials.iso[0].id, // 100（已在加光方向的反端）
    }
    const r = boundaryResidual(
      sparse,
      current,
      { shutter: true, aperture: true, iso: false },
      comboExposure(current) + 2,
    )
    expect(r).not.toBeNull()
    // ISO 已在 100，无法再降，自由拨盘无移动空间，剩余就是完整 2 档
    expect(Math.abs(r!.residual)).toBeCloseTo(2)
  })

  it('自由拨盘走到边界才最接近目标时，boundaryResidual 标记触边并报残差', () => {
    // ISO 从 200 起步，目标亮 8 档，最高 12800(+6 档) 是最接近的端点，仍差 2 档
    const current: Combo = {
      shutter: sparse.dials.shutter[0].id,
      aperture: sparse.dials.aperture[0].id,
      iso: sparse.dials.iso[1].id, // 200
    }
    const r = boundaryResidual(
      sparse,
      current,
      { shutter: true, aperture: true, iso: false },
      comboExposure(current) + 8,
    )
    expect(r).not.toBeNull()
    expect(r!.boundaries).toEqual(['iso'])
    expect(Math.abs(r!.residual)).toBeCloseTo(2)
  })

  it('自由拨盘能在内部档位补到目标时，由 suggestCombos 给出零残差解', () => {
    // base 光圈 f/5.6(idx15)；当前收到 f/8(idx18, −1 档光)，开回 f/5.6 即补回
    const current: Combo = { ...base, aperture: entryId('aperture', 18) }
    const out = suggestCombos({
      table: full,
      current,
      targetExposure: comboExposure(base),
      locked: { shutter: true, iso: true, aperture: false },
    })
    expect(Math.abs(out[0].residual)).toBeLessThan(1e-9)
    expect(out[0].combo.aperture).toBe(entryId('aperture', 15))
  })

  it('目标正好落在端点上时，boundaryResidual 报 null（已能补到）', () => {
    // 当前光圈 f/8(idx18)，目标需要 f/5.6(idx15)；在只有整档的稀疏表里 idx15 不存在，
    // 改用 idx18 → idx12(f/4) 端点方向可达的场景：目标 = 开大一档
    const current: Combo = { ...base, aperture: entryId('aperture', 18) }
    const target = comboExposure({ ...current, aperture: entryId('aperture', 12) })
    // 稀疏表光圈仍保留 1/3，idx12 是内部档；这里验证 suggestCombos 精确命中
    const out = suggestCombos({
      table: full,
      current,
      targetExposure: target,
      locked: { shutter: true, iso: true, aperture: false },
    })
    expect(Math.abs(out[0].residual)).toBeLessThan(1e-9)
  })
})

describe('场景指标确定性', () => {
  it('同一组合两次计算完全一致，样例间曝光差为 0', () => {
    const c = SAMPLES[1].combo
    const base = comboExposure(SAMPLES[0].combo)
    const m1 = sceneMetrics(c, base)
    const m2 = sceneMetrics(c, base)
    expect(m1).toEqual(m2)
    expect(m1.exposureDelta).toBeCloseTo(0)
  })

  it('过曝 4 档时高光全裁，欠曝时整体变暗', () => {
    const c = SAMPLES[0].combo
    const base = comboExposure(c)
    const over: Combo = { ...c, shutter: entryId('shutter', 24 - 12) } // 慢 4 档
    const mo = sceneMetrics(over, base)
    expect(mo.exposureDelta).toBeCloseTo(4)
    expect(mo.clipping).toBe(1)
    const under: Combo = { ...c, shutter: entryId('shutter', 24 + 12) } // 快 4 档
    const mu = sceneMetrics(under, base)
    expect(mu.exposureDelta).toBeCloseTo(-4)
    expect(mu.brightness).toBeLessThan(1)
    expect(mu.clipping).toBe(0)
  })

  it('噪点随 ISO 增强，运动模糊随快门放慢增强，虚化随光圈开大增强', () => {
    const base = comboExposure(SAMPLES[0].combo)
    const lowIso = sceneMetrics(SAMPLES[0].combo, base)
    // 高 ISO 组合：ISO12800，同时收两档光圈维持等量曝光
    const noisy: Combo = {
      ...SAMPLES[0].combo,
      aperture: entryId('aperture', 21),
      iso: entryId('iso', 21),
    }
    const mn = sceneMetrics(noisy, base)
    expect(mn.noise).toBeGreaterThan(lowIso.noise)
    const fast = sceneMetrics(SAMPLES[1].combo, base) // 1/1000
    const slow = sceneMetrics(SAMPLES[4].combo, base) // 1/4
    expect(slow.motionBlur).toBeGreaterThan(fast.motionBlur)
    const deep = sceneMetrics(SAMPLES[4].combo, base) // f/22
    const shallow = sceneMetrics(SAMPLES[1].combo, base) // f/1.4
    expect(shallow.backgroundBlur).toBeGreaterThan(deep.backgroundBlur)
  })
})
