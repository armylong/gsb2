import { describe, expect, it } from 'vitest'
import { CATALOG_INDEX, MAIN_PASTE_SAMPLE, normalizeKey } from '../data/teachingAids'
import { parsePasteText, planImport, resolveWord, type TagItem } from './tagCore'

function tag(partial: Partial<TagItem> & { id: string; label: string }): TagItem {
  return { origin: 'seed', ...partial }
}

describe('normalizeKey', () => {
  it('忽略空白、全角空格和大小写', () => {
    expect(normalizeKey('  尺子 ')).toBe('尺子')
    expect(normalizeKey('弹 簧 秤')).toBe('弹簧秤')
    expect(normalizeKey('Ｐｉｎｇ')).toBe('ping')
  })
})

describe('resolveWord 同义名归并', () => {
  it('同义名命中规范项并带回 canonical 信息', () => {
    const result = resolveWord('尺子', [], CATALOG_INDEX)
    expect(result.status).toBe('add')
    if (result.status === 'add') {
      expect(result.canonicalId).toBe('cat-ruler')
      expect(result.canonicalName).toBe('直尺')
      expect(result.linked).toBe(true)
      expect(result.label).toBe('尺子') // 保留用户输入的别名文字
    }
  })

  it('已有同 canonicalId 的标签时判重，并解释原因、给出已有标签', () => {
    const existing = [tag({ id: 't1', label: '三角板', canonicalId: 'cat-triangle', canonicalName: '三角尺', linked: true })]
    const result = resolveWord('三角尺', existing, CATALOG_INDEX)
    expect(result.status).toBe('duplicate')
    if (result.status === 'duplicate') {
      expect(result.duplicateKind).toBe('same-item')
      expect(result.existing.id).toBe('t1')
      expect(result.message).toContain('三角尺')
      expect(result.message).toContain('三角板')
      expect(result.message).toContain('没有再添一枚')
    }
  })

  it('字面相同的自造名按文字判重', () => {
    const existing = [tag({ id: 't2', label: '画图工具' })]
    const result = resolveWord('画图工具', existing, CATALOG_INDEX)
    expect(result.status).toBe('duplicate')
    if (result.status === 'duplicate') expect(result.duplicateKind).toBe('same-text')
  })

  it('空串和纯空白返回 empty', () => {
    expect(resolveWord('   ', [], CATALOG_INDEX).status).toBe('empty')
    expect(resolveWord('', [], CATALOG_INDEX).status).toBe('empty')
  })

  it('词库外的自造短名直接可加', () => {
    const result = resolveWord('教研组自留短名', [], CATALOG_INDEX)
    expect(result.status).toBe('add')
    if (result.status === 'add') {
      expect(result.linked).toBe(false)
      expect(result.canonicalId).toBeUndefined()
    }
  })
})

describe('parsePasteText', () => {
  it('支持中英文逗号、顿号、分号、换行切分', () => {
    expect(parsePasteText('直尺，尺子、三角板；量角器\n圆规')).toEqual([
      '直尺',
      '尺子',
      '三角板',
      '量角器',
      '圆规',
    ])
  })

  it('保留连续分隔符产生的内部空段，只去掉首尾边界空段', () => {
    expect(parsePasteText('a；；b')).toEqual(['a', '', 'b'])
    expect(parsePasteText('a,b\n')).toEqual(['a', 'b'])
    expect(parsePasteText('\na,b')).toEqual(['a', 'b'])
    expect(parsePasteText('\n\na,b\n')).toEqual(['', 'a', 'b'])
    expect(parsePasteText('a,   ,b')).toEqual(['a', '   ', 'b'])
  })

  it('兼容 CRLF 换行，不误报空项', () => {
    expect(parsePasteText('a\r\nb\r\n')).toEqual(['a', 'b'])
  })
})

describe('planImport 批量明细', () => {
  it('示例粘贴：只加入能用的，重名与空项全部进明细', () => {
    const current: TagItem[] = [
      tag({ id: 'locked-code', label: '教具编号 JY-0912', locked: true }),
      tag({ id: 'seed-tri', label: '三角板', canonicalId: 'cat-triangle', canonicalName: '三角尺', linked: true }),
      tag({ id: 'seed-proto', label: '量角器', canonicalId: 'cat-protractor', canonicalName: '量角器', linked: true }),
    ]
    const tokens = parsePasteText(MAIN_PASTE_SAMPLE)
    const plan = planImport(tokens, current, CATALOG_INDEX)

    // 示例：直尺，尺子，三角尺、三角板；；半圆仪，，弹簧秤
    expect(tokens).toEqual(['直尺', '尺子', '三角尺', '三角板', '', '半圆仪', '', '弹簧秤'])
    expect(tokens).toHaveLength(8)
    expect(plan.added.map((t) => t.label)).toEqual(['直尺', '弹簧秤'])
    // 直尺先加入 -> 尺子与本次刚加入的直尺同项（batch）
    const dupIssues = plan.issues.filter((i) => i.reason === 'duplicate')
    const emptyIssues = plan.issues.filter((i) => i.reason === 'empty')
    expect(emptyIssues).toHaveLength(2)
    expect(dupIssues.length).toBe(4)
    // 三角尺 / 三角板 都撞预置的「三角板」
    const triIssues = dupIssues.filter((i) => i.existingTagId === 'seed-tri')
    expect(triIssues).toHaveLength(2)
    // 半圆仪撞预置的「量角器」
    expect(dupIssues.find((i) => i.raw === '半圆仪')?.existingTagId).toBe('seed-proto')
    // 尺子撞本次新加入的「直尺」
    const rulerAlias = dupIssues.find((i) => i.raw === '尺子')
    expect(rulerAlias?.batch).toBe(true)
    expect(plan.total).toBe(8)
  })

  it('同一次粘贴内重复的自造词只加第一枚', () => {
    const plan = planImport(parsePasteText('口算牌,口算牌,,认字卡'), [], CATALOG_INDEX)
    expect(plan.added.map((t) => t.label)).toEqual(['口算牌', '认字卡'])
    expect(plan.issues.some((i) => i.reason === 'empty')).toBe(true)
    expect(plan.issues.find((i) => i.raw === '口算牌')?.reason).toBe('duplicate')
  })
})
