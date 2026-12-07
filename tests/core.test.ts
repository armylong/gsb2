import { describe, expect, it } from 'vitest'
import {
  allCodes,
  getFormat,
  maxCode,
  minSubnormal,
  allCodes as _codes,
  codeLabel,
  bitsOf,
  findCode,
  formatFacts,
} from '../src/lib/format'
import { parseDecimal, ratioToDecimal, dyadicToDecimal, ratio } from '../src/lib/rational'
import { neighborsOf, roundChoice, compareInCell, lastBit } from '../src/lib/rounding'
import { DEMOS } from '../src/lib/demos'

const A = getFormat('A')
const B = getFormat('B')

describe('十进制解析 vows', () => {
  it('不把输入先变成 double', () => {
    const p = parseDecimal('0.1')
    expect(p.value).toEqual(ratio(1n, 10n))
    expect(p.digits).toBe(1)
  })

  it('支持科学写法与负号', () => {
    expect(parseDecimal('-1.25e-2').value).toEqual(ratio(-125n, 10000n))
    expect(parseDecimal('.5').value).toEqual(ratio(1n, 2n))
    expect(parseDecimal('12.').value).toEqual(ratio(12n))
  })

  it('拒绝非法文本', () => {
    expect(() => parseDecimal('abc')).toThrow()
    expect(parseDecimal('0').value.n).toBe(0n)
    expect(() => parseDecimal('1e999')).toThrow()
  })

  it('精确写回十进制', () => {
    expect(dyadicToDecimal(3n, -2)).toBe('0.75')
    expect(dyadicToDecimal(1n, 5)).toBe('32')
    expect(ratioToDecimal(ratio(-1n, 8n))).toBe('-0.125')
  })
})

describe('两档格式', () => {
  it('A 档位宽与边界', () => {
    expect(formatFacts(A).bits).toBe(7)
    expect(formatFacts(A).max).toBe('30')
    expect(formatFacts(A).minNormal).toBe('0.25')
    expect(formatFacts(A).minSubnormal).toBe('0.03125')
    expect(formatFacts(A).ulpAtMax).toBe('2')
  })

  it('B 档位宽与边界', () => {
    expect(formatFacts(B).bits).toBe(9)
    expect(formatFacts(B).max).toBe('496')
    expect(formatFacts(B).minNormal).toBe('0.015625')
    expect(formatFacts(B).minSubnormal).toBe('0.0009765625')
  })

  it('全序表严格递增，且不少于正负与零', () => {
    for (const fmt of [A, B]) {
      const codes = allCodes(fmt)
      const expected = 2 * (2 ** fmt.expBits - 1) * 2 ** fmt.fracBits + 2 * (2 ** fmt.fracBits - 1) + 1
      expect(codes.length).toBe(expected)
      for (let i = 1; i < codes.length; i++) {
        const prev = codes[i - 1]!.value
        const cur = codes[i]!.value
        expect(prev.n * cur.d < cur.n * prev.d).toBe(true)
      }
    }
  })

  it('位字段拼出的值和存储值对得上', () => {
    const codesA = allCodes(A)
    for (const c of codesA) {
      const rebuilt = c.kind === 'zero' ? null : findCode(A, c.sign as 1 | -1, c.expRaw, c.mant)
      if (rebuilt) expect(rebuilt.value).toEqual(c.value)
    }
    const bits = bitsOf(A, codesA[codesA.length - 1]!)
    expect(bits.sign + bits.exponent + bits.fraction).toBe('0111111')
  })
})

describe('两侧邻值', () => {
  it('0.1 在 A 档被夹在 0.09375 和 0.125 之间', () => {
    const n = neighborsOf(A, parseDecimal('0.1').value)
    expect(codeLabel(n.lo)).toBe('0.09375')
    expect(codeLabel(n.hi)).toBe('0.125')
    expect(n.exact).toBeNull()
  })

  it('0.5 刚好能存，直接对上', () => {
    const n = neighborsOf(A, parseDecimal('0.5').value)
    expect(n.exact).not.toBeNull()
    expect(codeLabel(n.exact!)).toBe('0.5')
  })

  it('负数邻值顺序正确', () => {
    const n = neighborsOf(A, parseDecimal('-0.1').value)
    expect(codeLabel(n.lo)).toBe('-0.125')
    expect(codeLabel(n.hi)).toBe('-0.09375')
  })

  it('靠近零时有一侧是零', () => {
    const n = neighborsOf(A, parseDecimal('0.02').value)
    expect(codeLabel(n.lo)).toBe('0')
    expect(codeLabel(n.hi)).toBe('0.03125')
    expect(n.nearZero).toBe(false)
    const m = neighborsOf(A, parseDecimal('0.01').value)
    expect(codeLabel(m.lo)).toBe('0')
    expect(codeLabel(m.hi)).toBe('0.03125')
    expect(m.nearZero).toBe(true)
  })

  it('靠近指数分界时上下格距不同', () => {
    const n = neighborsOf(A, parseDecimal('0.47').value)
    // 0.46875 上方的格距从 0.03125 变成 0.0625
    expect(codeLabel(n.lo)).toBe('0.46875')
    expect(codeLabel(n.hi)).toBe('0.5')
    expect(n.crossesBoundary).toBe(true)
  })

  it('越过最大幅值给出溢出标记', () => {
    const n = neighborsOf(A, parseDecimal('33').value)
    expect(n.overflow).toBe(true)
    expect(codeLabel(maxCode(A, 1))).toBe('30')
  })
})

describe('三条取整规则', () => {
  it('正数三条规则方向一致口径', () => {
    const v = parseDecimal('0.1').value
    const near = roundChoice(A, v, 'nearest')
    expect(codeLabel(near.chosen)).toBe('0.09375')
    expect(codeLabel(roundChoice(A, v, 'truncate').chosen)).toBe('0.09375')
    expect(codeLabel(roundChoice(A, v, 'up').chosen)).toBe('0.125')
  })

  it('负数向上取朝零方向', () => {
    const v = parseDecimal('-0.1').value
    expect(codeLabel(roundChoice(A, v, 'up').chosen)).toBe('-0.09375')
    expect(codeLabel(roundChoice(A, v, 'truncate').chosen)).toBe('-0.09375')
    expect(codeLabel(roundChoice(A, v, 'nearest').chosen)).toBe('-0.09375')
    const v2 = parseDecimal('-0.12').value
    // -0.12 夹在 -0.125 和 -0.09375 之间
    expect(codeLabel(roundChoice(A, v2, 'up').chosen)).toBe('-0.09375')
    expect(codeLabel(roundChoice(A, v2, 'truncate').chosen)).toBe('-0.09375')
    expect(codeLabel(roundChoice(A, v2, 'nearest').chosen)).toBe('-0.125')
  })

  it('正中就该就近取偶数末位', () => {
    // A 档 0.09375 与 0.125 之间中点 0.109375
    const v = parseDecimal('0.109375').value
    const near = roundChoice(A, v, 'nearest')
    expect(near.cause).toBe('midpoint-even-up')
    expect(lastBit(near.chosen)).toBe(0)
    expect(codeLabel(near.chosen)).toBe('0.125')
  })

  it('正中时下侧末位为偶就留下', () => {
    // 0.25 末位为偶、0.28125 末位为奇，中点是 0.265625
    const v = parseDecimal('0.265625').value
    const near = roundChoice(A, v, 'nearest')
    expect(near.cause).toBe('midpoint-even-down')
    expect(codeLabel(near.chosen)).toBe('0.25')
  })

  it('正中但下侧末位为奇时取上侧', () => {
    // 0.28125 末位为奇、0.3125 末位为偶，中点是 0.296875
    const v = parseDecimal('0.296875').value
    const near = roundChoice(A, v, 'nearest')
    expect(near.cause).toBe('midpoint-even-up')
    expect(codeLabel(near.chosen)).toBe('0.3125')
  })

  it('负数正中同样按末位偶数', () => {
    const v = parseDecimal('-0.109375').value
    const near = roundChoice(A, v, 'nearest')
    expect(codeLabel(near.chosen)).toBe('-0.125')
    expect(lastBit(near.chosen)).toBe(0)
    expect(near.cause).toBe('midpoint-even-down')
  })

  it('恰好能存时三条规则都同值', () => {
    const v = parseDecimal('0.75').value
    for (const rule of ['nearest', 'truncate', 'up'] as const) {
      expect(codeLabel(roundChoice(A, v, rule).chosen)).toBe('0.75')
    }
  })

  it('跨档进位', () => {
    // 0.2495 在 A 档就近取会进到 0.25（下一档的起点）
    const v = parseDecimal('0.2495').value
    expect(codeLabel(roundChoice(A, v, 'nearest').chosen)).toBe('0.25')
    expect(codeLabel(roundChoice(A, v, 'truncate').chosen)).toBe('0.21875')
    expect(codeLabel(roundChoice(A, v, 'up').chosen)).toBe('0.25')
  })
})

describe('同一格误差对比', () => {
  it('0.10 与 0.1001 在 A 档落到同一格，误差不同', () => {
    const a = parseDecimal('0.10')
    const b = parseDecimal('0.1001')
    const ra = roundChoice(A, a.value, 'nearest')
    const rb = roundChoice(A, b.value, 'nearest')
    expect(codeLabel(ra.chosen)).toBe(codeLabel(rb.chosen))
    const cmp = compareInCell(A, [
      { text: a.text, value: a.value, choice: ra },
      { text: b.text, value: b.value, choice: rb },
    ])
    expect(cmp).not.toBeNull()
    expect(cmp!.worse).toBe('0.1001')
    expect(ratioToDecimal(cmp!.entries[1]!.errorMagnitude)).toBe('0.00635')
  })
})

describe('演示题', () => {
  it('每题引用的值都能解析', () => {
    for (const demo of DEMOS) {
      expect(() => parseDecimal(demo.input)).not.toThrow()
    }
  })
})

describe('额定外场景', () => {
  it('零输入两侧都是零', () => {
    const n = neighborsOf(A, parseDecimal('0').value)
    expect(codeLabel(n.lo)).toBe('0')
    expect(codeLabel(n.hi)).toBe('0')
    expect(n.exact).not.toBeNull()
  })

  it('B 档跨档进位：0.1245 夹在 0.12109375 和 0.125 之间', () => {
    const n = neighborsOf(B, parseDecimal('0.1245').value)
    expect(codeLabel(n.lo)).toBe('0.12109375')
    expect(codeLabel(n.hi)).toBe('0.125')
    expect(n.crossesBoundary).toBe(true)
  })

  it('精确值最多只是格点的输入不会被误差区吞掉', () => {
    const v = parseDecimal('-0.75').value
    const ch = roundChoice(A, v, 'nearest')
    expect(ch.cause).toBe('exact')
    expect(ratioToDecimal(ch.error)).toBe('0')
  })

  it('B 档的最小间隔比 A 档细', () => {
    const a = minSubnormal(A)
    const b = minSubnormal(B)
    // A: 2^-5 = 1/32；B: 2^-10 = 1/1024，相差 32 倍
    expect(a.n * b.d).toBe(32n * b.n * a.d)
  })
})
