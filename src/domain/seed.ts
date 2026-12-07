import type { Item, PriorityRule, Relation } from './types'

/** 演示素材: 自己编的编号 + 短标签, 覆盖 R2/R02/R10、中文修订、中间空格、缺号等情况 */
export const SEED_ITEMS: Item[] = [
  { id: 'seed-1', code: 'R2', label: '总则', entryIndex: 0 },
  { id: 'seed-2', code: 'R02', label: '术语补编', entryIndex: 1 },
  { id: 'seed-3', code: 'R10', label: '验收', entryIndex: 2 },
  { id: 'seed-4', code: 'R2修订', label: '总则修订单', entryIndex: 3 },
  { id: 'seed-5', code: 'R 2', label: '归档副本', entryIndex: 4 },
  { id: 'seed-6', code: 'R10附', label: '验收附录', entryIndex: 5 },
  { id: 'seed-7', code: 'R附录', label: '缺号附录', entryIndex: 6 },
  { id: 'seed-8', code: 'R010', label: '旧编号', entryIndex: 7 },
  { id: 'seed-9', code: 'R1', label: '范围', entryIndex: 8 }
]

export const SEED_RULES: PriorityRule[] = [
  { id: 'seed-rule-1', kind: 'suffix', pattern: '修订', rank: 10 },
  { id: 'seed-rule-2', kind: 'missing-number', pattern: '', rank: 20 },
  { id: 'seed-rule-3', kind: 'suffix', pattern: '附', rank: 30 }
]

export const SEED_RELATIONS: Relation[] = [
  { id: 'seed-rel-1', beforeCode: 'R1', afterCode: 'R2' },
  { id: 'seed-rel-2', beforeCode: 'R2', afterCode: 'R10' }
]

/**
 * 内置反例: 同一组编号在字面规则与数字片段规则下, 排在最前的条目不同。
 * 字面规则下中间空格的代码点最小, 'R 2' 第一;
 * 数字片段规则忽略中间空格并按数值, 'R1' 第一。
 */
export const COUNTEREXAMPLE_ITEMS: Item[] = [
  { id: 'cex-1', code: 'R 2', label: '带空格件', entryIndex: 0 },
  { id: 'cex-2', code: 'R02', label: '前导零件', entryIndex: 1 },
  { id: 'cex-3', code: 'R2', label: '常规件', entryIndex: 2 },
  { id: 'cex-4', code: 'R1', label: '小号件', entryIndex: 3 },
  { id: 'cex-5', code: 'R10', label: '大号件', entryIndex: 4 }
]
