import { describe, expect, it } from 'vitest'
import { COMMA_LOCALE, DOT_LOCALE } from './locales'
import {
  applyStep,
  compareDecimal,
  formatCanonical,
  formatEditable,
  formatForSubmit,
  parseInput,
  validate,
  valueFromNormalized,
  valueToNormalized,
  type DecimalValue,
  type NumberConfig,
} from './index'

const cfg = (over: Partial<NumberConfig> = {}): NumberConfig => ({
  precision: 2,
  min: '-100',
  max: '100',
  step: '0.01',
  ...over,
})

const v = (s: string): DecimalValue => {
  const d = valueFromNormalized(s)
  if (!d) throw new Error(`bad fixture ${s}`)
  return d
}

describe('parseInput — 录入中间态不被吞掉', () => {
  it('只有负号 / 正号 视为 incomplete', () => {
    expect(parseInput('-', DOT_LOCALE).kind).toBe('incomplete')
    expect(parseInput('+', COMMA_LOCALE).kind).toBe('incomplete')
  })

  it('负号加分隔符、分隔符结尾都可继续输入', () => {
    for (const text of ['-.', '-.5'.slice(0, 2), '.', ',', '1.', '1,', '-1.', '-1,']) {
      const locale = text.includes(',') ? COMMA_LOCALE : DOT_LOCALE
      expect(parseInput(text, locale).kind, `text=${text}`).toBe('incomplete')
    }
  })

  it('末尾零是完整数字, 不会被截断', () => {
    const r = parseInput('1.200', DOT_LOCALE)
    expect(r.kind).toBe('complete')
    if (r.kind === 'complete') expect(r.value.digits).toBe('1.200')
  })

  it('允许省略整数位 .5 / -.5', () => {
    const r1 = parseInput('.5', DOT_LOCALE)
    expect(r1.kind).toBe('complete')
    if (r1.kind === 'complete') expect(valueToNormalized(r1.value)).toBe('0.5')
    const r2 = parseInput('-.5', DOT_LOCALE)
    expect(r2.kind).toBe('complete')
    if (r2.kind === 'complete') expect(valueToNormalized(r2.value)).toBe('-0.5')
    const r3 = parseInput(',5', COMMA_LOCALE)
    expect(r3.kind).toBe('complete')
    if (r3.kind === 'complete') expect(valueToNormalized(r3.value)).toBe('0.5')
  })

  it('空串', () => {
    expect(parseInput('   ', DOT_LOCALE).kind).toBe('empty')
  })

  it('非法字符与重复分隔符', () => {
    expect(parseInput('12a3', DOT_LOCALE).kind).toBe('invalid')
    expect(parseInput('1.2.3', DOT_LOCALE).kind).toBe('invalid')
    expect(parseInput('1,2,3', COMMA_LOCALE).kind).toBe('invalid')
  })
})

describe('parseInput — 两种 locale 的基本解释', () => {
  it('点小数习惯', () => {
    const r = parseInput('1,234.56', DOT_LOCALE)
    expect(r.kind).toBe('complete')
    if (r.kind === 'complete') {
      expect(valueToNormalized(r.value)).toBe('1234.56')
      expect(r.groupCount).toBe(1)
    }
  })

  it('逗号小数习惯', () => {
    const r = parseInput('1.234,56', COMMA_LOCALE)
    expect(r.kind).toBe('complete')
    if (r.kind === 'complete') expect(valueToNormalized(r.value)).toBe('1234.56')
  })

  it('逗号习惯下空格分组', () => {
    const r = parseInput('1 234,56', COMMA_LOCALE)
    expect(r.kind).toBe('complete')
    if (r.kind === 'complete') expect(valueToNormalized(r.value)).toBe('1234.56')
  })

  it('负号与负零保留', () => {
    const r = parseInput('-0', DOT_LOCALE)
    expect(r.kind).toBe('complete')
    if (r.kind === 'complete') {
      expect(r.value.negative).toBe(true)
      expect(valueToNormalized(r.value)).toBe('-0')
    }
    expect(parseInput('-0.000', DOT_LOCALE).kind).toBe('complete')
  })

  it('全角数字与符号', () => {
    const r = parseInput('－１２３．４５', DOT_LOCALE)
    expect(r.kind).toBe('complete')
    if (r.kind === 'complete') expect(valueToNormalized(r.value)).toBe('-123.45')
  })
})

describe('parseInput — 不换行空格等特殊空白', () => {
  it('NBSP 作分组符', () => {
    const r = parseInput('1 234.56', DOT_LOCALE)
    expect(r.kind).toBe('complete')
    if (r.kind === 'complete') expect(valueToNormalized(r.value)).toBe('1234.56')
  })

  it('NNBSP 作分组符', () => {
    const r = parseInput('1 234,56', COMMA_LOCALE)
    expect(r.kind).toBe('complete')
    if (r.kind === 'complete') expect(valueToNormalized(r.value)).toBe('1234.56')
  })

  it('含 NBSP 的歧义文本保留原文', () => {
    const r = parseInput('1 234', DOT_LOCALE)
    // 空格在两种 locale 都是分组符, 不应产生歧义
    expect(r.kind).toBe('complete')
  })

  it('零宽字符被丢弃后正常解析', () => {
    const r = parseInput('1​23.4', DOT_LOCALE)
    expect(r.kind).toBe('complete')
    if (r.kind === 'complete') expect(valueToNormalized(r.value)).toBe('123.4')
  })
})

describe('parseInput — 歧义粘贴把选择留给录入人', () => {
  it('点习惯下粘贴 1.234 有两种解释且保留原文', () => {
    const r = parseInput('1.234', DOT_LOCALE, 'paste')
    expect(r.kind).toBe('ambiguous')
    if (r.kind === 'ambiguous') {
      expect(r.raw).toBe('1.234')
      expect(r.interpretations).toHaveLength(2)
      const nums = r.interpretations.map((i) => valueToNormalized(i.value)).sort()
      expect(nums).toEqual(['1.234', '1234'])
    }
  })

  it('逗号习惯下粘贴 1,234 有两种解释', () => {
    const r = parseInput('1,234', COMMA_LOCALE, 'paste')
    expect(r.kind).toBe('ambiguous')
    if (r.kind === 'ambiguous') {
      const nums = r.interpretations.map((i) => valueToNormalized(i.value)).sort()
      expect(nums).toEqual(['1.234', '1234'])
    }
  })

  it('键盘录入时不弹歧义, 直接信任当前 locale', () => {
    expect(parseInput('1.234', DOT_LOCALE, 'type').kind).toBe('complete')
    expect(parseInput('1,234', COMMA_LOCALE, 'type').kind).toBe('complete')
  })

  it('规范分组写法不产生歧义', () => {
    expect(parseInput('1,234.56', DOT_LOCALE, 'paste').kind).toBe('complete')
    expect(parseInput('1.234,56', COMMA_LOCALE, 'paste').kind).toBe('complete')
  })

  it('空格分隔在两种习惯下同义, 不产生歧义', () => {
    expect(parseInput('1 234', DOT_LOCALE, 'paste').kind).toBe('complete')
    expect(parseInput('1 234', COMMA_LOCALE, 'paste').kind).toBe('complete')
  })

  it('两种解释数值相同时不算歧义(尾随零/负零)', () => {
    expect(parseInput('-0.000', DOT_LOCALE, 'paste').kind).toBe('complete')
    expect(parseInput('12', DOT_LOCALE, 'paste').kind).toBe('complete')
  })
})

describe('validate — 三类错误可区分', () => {
  it('超精度', () => {
    expect(validate(v('1.234'), cfg()).code).toBe('precision')
  })
  it('超范围(下界)', () => {
    expect(validate(v('-100.01'), cfg()).code).toBe('range')
  })
  it('超范围(上界)', () => {
    expect(validate(v('100.01'), cfg()).code).toBe('range')
  })
  it('步长不合', () => {
    // 放宽精度到 3 位, 避免精度错误先于步长错误命中
    expect(validate(v('0.015'), cfg({ precision: 3 })).code).toBe('step')
    expect(validate(v('12.35'), cfg({ step: '0.1' })).code).toBe('step')
  })
  it('正常值', () => {
    expect(validate(v('12.34'), cfg()).code).toBe('ok')
    expect(validate(v('-0'), cfg({ step: null })).code).toBe('ok')
  })
  it('负零按数值 0 参与比较与步长', () => {
    expect(validate(v('-0'), cfg()).code).toBe('ok')
  })
})

describe('applyStep — bigint 步进与往返', () => {
  const base = cfg({ min: '-1', max: '1', step: '0.1', precision: 2 })

  it('加十次再减十次精确回到原值', () => {
    let cur = v('0')
    const start = valueToNormalized(cur)
    for (let i = 0; i < 10; i++) cur = applyStep(cur, base, 1)
    expect(valueToNormalized(cur)).toBe('1')
    for (let i = 0; i < 10; i++) cur = applyStep(cur, base, -1)
    expect(valueToNormalized(cur)).toBe(start)
  })

  it('跨过零点', () => {
    let cur = v('0.1')
    cur = applyStep(cur, base, -1)
    expect(valueToNormalized(cur)).toBe('0')
    cur = applyStep(cur, base, -1)
    expect(valueToNormalized(cur)).toBe('-0.1')
    cur = applyStep(cur, base, 1)
    expect(valueToNormalized(cur)).toBe('0')
  })

  it('在边界被钳制, 不会越界', () => {
    const top = applyStep(v('1'), base, 1)
    expect(valueToNormalized(top)).toBe('1')
    const bottom = applyStep(v('-1'), base, -1)
    expect(valueToNormalized(bottom)).toBe('-1')
  })

  it('不在网格上先吸附最近网格点', () => {
    const r = applyStep(v('0.14'), base, 1)
    expect(valueToNormalized(r)).toBe('0.2')
    const r2 = applyStep(v('0.16'), base, -1)
    expect(valueToNormalized(r2)).toBe('0.1')
  })

  it('小步长往返 0.01', () => {
    const c = cfg({ min: null, max: null, step: '0.01', precision: 2 })
    let cur = v('0.07')
    for (let i = 0; i < 100; i++) cur = applyStep(cur, c, 1)
    for (let i = 0; i < 100; i++) cur = applyStep(cur, c, -1)
    expect(valueToNormalized(cur)).toBe('0.07')
  })

  it('负零步进后符号正确', () => {
    const c = cfg({ min: '-1', max: '1', step: '0.1', precision: 2 })
    const down = applyStep(v('-0'), c, -1)
    expect(down.negative).toBe(true)
    expect(valueToNormalized(down)).toBe('-0.1')
    const up = applyStep(v('-0'), c, 1)
    expect(valueToNormalized(up)).toBe('0.1')
  })
})

describe('格式化', () => {
  it('编辑态保留尾随零与负号', () => {
    expect(formatEditable(v('1.200'), DOT_LOCALE)).toBe('1.200')
    expect(formatEditable(v('-0.50'), COMMA_LOCALE)).toBe('-0,50')
  })
  it('失焦规范态带分组', () => {
    expect(formatCanonical(v('1234.5'), DOT_LOCALE)).toBe('1,234.5')
    expect(formatCanonical(v('1234.5'), COMMA_LOCALE)).toBe('1.234,5')
    expect(formatCanonical(v('-0'), DOT_LOCALE)).toBe('-0')
  })
  it('提交态统一为点号无分组, 负零保留', () => {
    expect(formatForSubmit(v('1234.56'))).toBe('1234.56')
    expect(formatForSubmit(v('-0'))).toBe('-0')
  })
  it('compareDecimal 把负零当零', () => {
    expect(compareDecimal(v('-0'), v('0'))).toBe(0)
    expect(compareDecimal(v('-0.01'), v('0'))).toBe(-1)
  })
})
