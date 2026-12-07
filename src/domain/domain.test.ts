import { describe, expect, it } from 'vitest'
import { tokenize } from './tokenizer'
import { matchedRule } from './comparators'
import { sortItems, explainDiff } from './sort'
import { checkRelations } from './relations'
import { pinVersion, viewPinned } from './versions'
import { buildMarkdown } from './export'
import { COUNTEREXAMPLE_ITEMS } from './seed'
import type { Item, PriorityRule, Relation } from './types'

function mk(id: string, code: string, entryIndex: number, label = ''): Item {
  return { id, code, label, entryIndex }
}

describe('tokenize', () => {
  it('保留前导零、中间空格和中文逐字', () => {
    const t = tokenize('R02 修订')
    expect(t.map((x) => x.kind)).toEqual(['text', 'num', 'space', 'text', 'text'])
    expect(t[1]).toMatchObject({ raw: '02', num: 2 })
    expect(t[2].raw).toBe(' ')
  })

  it('全角空格也单独成片', () => {
    const t = tokenize('R　2')
    expect(t.map((x) => x.kind)).toEqual(['text', 'space', 'num'])
  })
})

describe('literal 排序', () => {
  const items = [mk('a', 'R2', 0), mk('b', 'R02', 1), mk('c', 'R10', 2), mk('d', 'R 2', 3)]
  it('空格代码点最小, R 2 排最前; R02 在 R10/R2 之前', () => {
    const r = sortItems(items, 'literal', [], 'stable')
    expect(r.ranked.map((x) => x.code)).toEqual(['R 2', 'R02', 'R10', 'R2'])
  })
  it('位移计算正确', () => {
    const r = sortItems(items, 'literal', [], 'stable')
    const d = r.ranked.find((x) => x.code === 'R 2')!
    expect(d.move).toBe(-3)
  })
})

describe('numeric 排序', () => {
  const items = [mk('a', 'R2', 0), mk('b', 'R02', 1), mk('c', 'R10', 2), mk('d', 'R 2', 3), mk('e', 'R1', 4)]
  it('按数值排, 空格跳过; 等值由 tiePolicy 决定', () => {
    const stable = sortItems(items, 'numeric', [], 'stable')
    // R1, 然后数值 2 的三个按录入序: R2, R02, R 2, 最后 R10
    expect(stable.ranked.map((x) => x.code)).toEqual(['R1', 'R2', 'R02', 'R 2', 'R10'])

    const cont = sortItems(items, 'numeric', [], 'continue')
    // 数值 2 的三个继续按字面: 'R 2'(空格) < 'R02'('0') < 'R2'
    expect(cont.ranked.map((x) => x.code)).toEqual(['R1', 'R 2', 'R02', 'R2', 'R10'])
  })

  it('R02 与 R2 数值等值, continue 模式前导零在字面兜底阶段生效', () => {
    const r = sortItems([mk('a', 'R2', 0), mk('b', 'R02', 1)], 'numeric', [], 'continue')
    expect(r.ranked.map((x) => x.code)).toEqual(['R02', 'R2'])
  })
})

describe('custom 优先词规则', () => {
  const items = [mk('a', 'R2', 0), mk('b', 'R2修订', 1), mk('c', 'R附录', 2), mk('d', 'R10', 3)]
  const rules: PriorityRule[] = [
    { id: 'r1', kind: 'suffix', pattern: '修订', rank: 10 },
    { id: 'r2', kind: 'missing-number', pattern: '', rank: 20 }
  ]
  it('修订最前, 缺号条目其次, 其余按数字片段', () => {
    const r = sortItems(items, 'custom', rules, 'continue')
    expect(r.ranked.map((x) => x.code)).toEqual(['R2修订', 'R附录', 'R2', 'R10'])
  })
  it('stable 模式下同级别保持录入序', () => {
    const r = sortItems([mk('a', 'R2', 0), mk('b', 'R02', 1)], 'custom', rules, 'stable')
    expect(r.ranked.map((x) => x.code)).toEqual(['R2', 'R02'])
  })
  it('缺号规则只命中没有数字的条目', () => {
    expect(matchedRule(mk('c', 'R附录', 2), rules).rule?.kind).toBe('missing-number')
    expect(matchedRule(mk('a', 'R2', 0), rules).rule).toBeNull()
  })
})

describe('explainDiff', () => {
  it('指出首个分歧片段且保留中文/空格/前导零信息', () => {
    const a = mk('a', 'R02', 0)
    const b = mk('b', 'R10', 1)
    const e = explainDiff(a, b, 'numeric', [], 'continue')
    expect(e.firstDiffIndex).toBe(1)
    expect(e.lines.join('\n')).toContain('数字「02」')
    expect(e.result).toBe('a-first')
  })
  it('字面模式按字符位置给分歧', () => {
    const e = explainDiff(mk('a', 'R 2', 0), mk('b', 'R2', 1), 'literal', [], 'stable')
    expect(e.firstDiffIndex).toBe(1)
    expect(e.lines.join('\n')).toContain('空格')
  })
  it('规则批量改变后解释跟着变(同一对条目, 换模式结论可反转)', () => {
    const a = mk('a', 'R2修订', 0)
    const b = mk('b', 'R1', 1)
    const numeric = explainDiff(a, b, 'numeric', [], 'continue')
    const rules: PriorityRule[] = [{ id: 'r1', kind: 'suffix', pattern: '修订', rank: 1 }]
    const custom = explainDiff(a, b, 'custom', rules, 'continue')
    expect(numeric.result).toBe('b-first')
    expect(custom.result).toBe('a-first')
  })
})

describe('关系约束与最短矛盾环', () => {
  const items = [mk('a', 'R1', 0), mk('b', 'R2', 1), mk('c', 'R10', 2)]
  it('无矛盾时拓扑序满足所有关系且保留基准排序', () => {
    const rels: Relation[] = [
      { id: 'x1', beforeCode: 'R10', afterCode: 'R1' },
      { id: 'x2', beforeCode: 'R2', afterCode: 'R10' }
    ]
    const check = checkRelations(rels, items, ['a', 'b', 'c'])
    expect(check.hasCycle).toBe(false)
    expect(check.constrainedOrder).toEqual(['b', 'c', 'a'])
    expect(Object.values(check.satisfied).every(Boolean)).toBe(true)
  })

  it('有矛盾时返回最短一圈的具体编号, 且不给出约束序', () => {
    const rels: Relation[] = [
      { id: 'x1', beforeCode: 'R1', afterCode: 'R2' },
      { id: 'x2', beforeCode: 'R2', afterCode: 'R10' },
      { id: 'x3', beforeCode: 'R10', afterCode: 'R1' },
      { id: 'x4', beforeCode: 'R10', afterCode: 'R2' }
    ]
    const check = checkRelations(rels, items, ['a', 'b', 'c'])
    expect(check.hasCycle).toBe(true)
    expect(check.shortestCycle).toHaveLength(2)
    expect(check.shortestCycle.every((c) => ['R1', 'R2', 'R10'].includes(c))).toBe(true)
    expect(check.constrainedOrder).toBeNull()
  })

  it('自环也算矛盾环', () => {
    const rels: Relation[] = [{ id: 'x1', beforeCode: 'R1', afterCode: 'R1' }]
    const check = checkRelations(rels, items, ['a', 'b', 'c'])
    expect(check.hasCycle).toBe(true)
    expect(check.shortestCycle).toEqual(['R1'])
  })
})

describe('固定版本与更名对应', () => {
  const items = [mk('a', 'R2', 0, '总则'), mk('b', 'R10', 1, '验收')]
  it('更名后按身份对应并标记 renamed; 新增项不进旧版本', () => {
    const v = pinVersion({
      name: 'v1',
      mode: 'numeric',
      tiePolicy: 'stable',
      rules: [],
      relations: [],
      order: ['a', 'b'],
      items,
      note: ''
    })
    const changed: Item[] = [
      { ...items[0], code: 'R2A', label: '总则(改)' },
      items[1],
      mk('c', 'R99', 2, '新增')
    ]
    const view = viewPinned(v, changed)
    expect(view.rows[0].status).toBe('renamed')
    expect(view.rows[0].snapshotCode).toBe('R2')
    expect(view.rows[0].currentCode).toBe('R2A')
    expect(view.newItems.map((i) => i.id)).toEqual(['c'])
  })

  it('删除条目标记 removed, 快照次序不丢', () => {
    const v = pinVersion({
      name: 'v1',
      mode: 'numeric',
      tiePolicy: 'stable',
      rules: [],
      relations: [],
      order: ['a', 'b'],
      items,
      note: ''
    })
    const view = viewPinned(v, [items[0]])
    expect(view.rows[1].status).toBe('removed')
    expect(view.rows.map((r) => r.snapshotCode)).toEqual(['R2', 'R10'])
  })
})

describe('内置反例', () => {
  it('字面与数字片段两种规则的第一名不同', () => {
    const lit = sortItems(COUNTEREXAMPLE_ITEMS, 'literal', [], 'stable')
    const num = sortItems(COUNTEREXAMPLE_ITEMS, 'numeric', [], 'continue')
    expect(lit.ranked[0].code).toBe('R 2')
    expect(num.ranked[0].code).toBe('R1')
    expect(lit.ranked[0].code).not.toBe(num.ranked[0].code)
  })
})

describe('Markdown 导出', () => {
  const items = [mk('a', 'R2', 0, '总则'), mk('b', 'R10', 1, '验收')]
  it('含最终次序、依据和双规则反例对照', () => {
    const v = pinVersion({
      name: '样稿',
      mode: 'numeric',
      tiePolicy: 'continue',
      rules: [],
      relations: [],
      order: ['a', 'b'],
      items,
      note: ''
    })
    const md = buildMarkdown({ version: v, currentItems: items, rules: [], tiePolicy: 'continue', relations: [] })
    expect(md).toContain('# 编号排序校验样稿 —— 样稿')
    expect(md).toContain('| 1 | R2 | 总则 |')
    expect(md).toContain('内置反例')
    expect(md).toMatch(/字面比较首位: \*\*R 2\*\*/)
    expect(md).toMatch(/数字片段比较首位: \*\*R1\*\*/)
  })

  it('更名条目在导出里标注按身份对应', () => {
    const v = pinVersion({
      name: '样稿2',
      mode: 'literal',
      tiePolicy: 'stable',
      rules: [],
      relations: [],
      order: ['a', 'b'],
      items,
      note: ''
    })
    const changed: Item[] = [{ ...items[0], code: 'R2A' }, items[1]]
    const md = buildMarkdown({ version: v, currentItems: changed, rules: [], tiePolicy: 'stable', relations: [] })
    expect(md).toContain('R2A')
    expect(md).toContain('已更名，按条目身份对应')
  })
})
