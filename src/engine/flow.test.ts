import { describe, expect, it } from 'vitest'
import { compilePattern, compileReplacement } from './compile'
import { scanLabel, applySelected, type CompiledRule } from './scan'

function makeRule(id: string, order: number, find: string, replace: string): CompiledRule {
  const p = compilePattern(find, false)
  const r = compileReplacement(replace, 'groupCount' in p ? p.groupCount : 0)
  if ('message' in p || 'message' in r) throw new Error('bad fixture rule')
  return { id, name: id, order, pattern: p, replacement: r }
}

describe('端到端流程（引擎层）', () => {
  const rules = [
    makeRule('long', 0, '旧称呼：[*]（先生', '展品说明：$1（老师'),
    makeRule('short', 1, '旧称呼', '说明'),
    makeRule('bracket-short', 2, '【[?]】', '（$1）'),
    makeRule('bracket-long', 3, '【[*]】', '〈$1〉'),
  ]

  it('长片段压住短规则：勾选应用后旧 id 失效，未触碰的命中 id 保留', () => {
    const text = '旧称呼：青花罐（先生旧藏），标记【珍】请保留。'

    // 1. 扫描：长片段被接受，短规则同区域被压住
    const first = scanLabel('L1', text, rules)
    const longHit = first.find((m) => m.ruleId === 'long' && !m.blocked)!
    const shortHit = first.find((m) => m.ruleId === 'short')!
    expect(longHit).toBeTruthy()
    expect(shortHit.blocked).toBe(true)
    const untouchedBracket = first.find(
      (m) => m.ruleId === 'bracket-short' && !m.blocked,
    )!
    expect(untouchedBracket.text).toBe('【珍】')

    // 2. 只勾选长片段并应用
    const next = applySelected(text, first, new Set([longHit.stableId]))
    expect(next).toBe('展品说明：青花罐（老师旧藏），标记【珍】请保留。')

    // 3. 重算：长片段命中消失（stableId 失效），未触碰的【珍】命中 stableId 原样保留
    const rescanned = scanLabel('L1', next, rules)
    const ids = new Set(rescanned.filter((m) => !m.blocked).map((m) => m.stableId))
    expect(ids.has(longHit.stableId)).toBe(false)
    expect(ids.has(untouchedBracket.stableId)).toBe(true)

    // 4. 手动改动命中所在文字：内容已变，旧勾选必须被识别为失效
    const edited = next.replace('标记【珍】请保留', '标记已更新请保留')
    const afterEdit = scanLabel('L1', edited, rules)
    const afterEditIds = new Set(afterEdit.map((m) => m.stableId))
    expect(afterEditIds.has(untouchedBracket.stableId)).toBe(false)
  })

  it('同一段文本上短规则与长规则都匹配：长片段贪婪包住短片段，按顺序消解', () => {
    const text = '标记【珍】与【甲乙丙】'
    const ms = scanLabel('L1', text, [rules[2], rules[3]])

    // 长规则贪婪：从第一个【吃到最后一个】，整段作为一次命中被接受
    const longHit = ms.find((m) => m.ruleId === 'bracket-long' && !m.blocked)!
    expect(longHit.text).toBe('【珍】与【甲乙丙】')
    expect(longHit.groups[0].text).toBe('珍】与【甲乙丙')
    expect(longHit.replacement).toBe('〈珍】与【甲乙丙〉')

    // 短规则确实匹配到了单字短片段【珍】，但因与长片段重叠被压住
    const shortHit = ms.find((m) => m.ruleId === 'bracket-short')!
    expect(shortHit.text).toBe('【珍】')
    expect(shortHit.blocked).toBe(true)
    expect(shortHit.blockedByRuleId).toBe('bracket-long')

    // 把长规则停用（从列表移除）后，短规则立刻可用
    const onlyShort = scanLabel('L1', text, [rules[2]])
    const zhen = onlyShort.find((m) => m.text === '【珍】')!
    expect(zhen.blocked).toBe(false)
    expect(zhen.replacement).toBe('（珍）')
  })

  it('应用被接受的长片段，被压住的短片段不参与，一处只换一次', () => {
    const text = '标记【珍】与【甲乙丙】'
    const ms = scanLabel('L1', text, [rules[2], rules[3]])
    const out = applySelected(text, ms, new Set(ms.map((m) => m.stableId)))
    expect(out).toBe('标记〈珍】与【甲乙丙〉')
  })

  it('多规则同区域绝不重复替换：全部勾选后输出可精确预期', () => {
    const text = '旧称呼：甲（先生'
    const matches = scanLabel('L1', text, rules)
    const out = applySelected(text, matches, new Set(matches.map((m) => m.stableId)))
    // 只有长规则被接受：旧称呼：甲（先生 -> 展品说明：甲（老师
    expect(out).toBe('展品说明：甲（老师')
  })

  it('通配符按普通字符的规则与通配规则并存互不干扰', () => {
    const literal: CompiledRule = (() => {
      const p = compilePattern('100%', true)
      const r = compileReplacement('全部', 0)
      if ('message' in p || 'message' in r) throw new Error('bad')
      return { id: 'lit', name: 'lit', order: 0, pattern: p, replacement: r }
    })()
    const ms = scanLabel('L1', '完好度 100%，不是 1000', [literal])
    expect(ms).toHaveLength(1)
    expect(applySelected('完好度 100%，不是 1000', ms, new Set(ms.map((m) => m.stableId)))).toBe(
      '完好度 全部，不是 1000',
    )
  })
})
