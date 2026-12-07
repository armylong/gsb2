import { describe, expect, it } from 'vitest'
import { COLOR_ORDER, glazeCell, RULES } from '../src/domain/colors'

describe('减法套色', () => {
  const mix = RULES.subtractive.mix
  it('三原色并集规则', () => {
    expect(mix('white', 'blue')).toBe('blue')
    expect(mix('yellow', 'blue')).toBe('green')
    expect(mix('red', 'yellow')).toBe('orange')
    expect(mix('red', 'blue')).toBe('purple')
    expect(mix('green', 'red')).toBe('indigo')
  })
  it('与顺序无关：两次入缸不等于直接第二染', () => {
    const twoStep = mix(mix('white', 'yellow'), 'blue')
    const direct = mix('white', 'blue')
    expect(twoStep).toBe('green')
    expect(direct).toBe('blue')
    expect(twoStep).not.toBe(direct)
  })
})

describe('顺序套色查表', () => {
  it('表内每个格子都有定义', () => {
    for (const base of COLOR_ORDER) {
      for (const dye of COLOR_ORDER) {
        expect(glazeCell(base, dye)).toBeTypeOf('string')
      }
    }
  })
  it('存在不对称格子，顺序影响结果', () => {
    expect(glazeCell('yellow', 'red')).toBe('orange')
    expect(glazeCell('red', 'yellow')).toBe('red')
    expect(glazeCell('yellow', 'red')).not.toBe(glazeCell('red', 'yellow'))
  })
})

describe('直接覆盖', () => {
  const mix = RULES.cover.mix
  it('新染料完全盖住旧色', () => {
    expect(mix('yellow', 'blue')).toBe('blue')
    expect(mix('indigo', 'white')).toBe('white')
  })
})
