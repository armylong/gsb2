// 初始文档与内置样例
import type { Doc, RuleSet } from './types'
import { makeDefaultFont } from './defaultFont'

export const SAMPLE_WORDS = 'WAVE TYPE KERN VAST YARD'
export const SAMPLE_TIGHT = 'AV VA WA YA TA FA LT TO TY YO AVA YOYO TOWARD'

function baseGroups() {
  return {
    left: [
      { id: 'lg-diag', name: '斜尾', chars: 'AVWY' },
      { id: 'lg-round', name: '圆尾', chars: 'CGOQ' },
    ],
    right: [
      { id: 'rg-diag', name: '斜头', chars: 'AVWY' },
      { id: 'rg-round', name: '圆头', chars: 'CGOQ' },
    ],
  }
}

function makeRulesA(): RuleSet {
  const g = baseGroups()
  return {
    leftGroups: g.left,
    rightGroups: g.right,
    groupRules: [{ id: 'gr-a1', leftGroupId: 'lg-diag', rightGroupId: 'rg-diag', value: -8 }],
    pairOverrides: [],
  }
}

function makeRulesB(): RuleSet {
  const g = baseGroups()
  return {
    leftGroups: g.left,
    rightGroups: g.right,
    groupRules: [{ id: 'gr-b1', leftGroupId: 'lg-diag', rightGroupId: 'rg-diag', value: -14 }],
    // T·O = 0：明确覆盖组规则的示例（T 不在斜尾组，这里仅演示 0 覆盖的语义）
    pairOverrides: [{ id: 'po-b1', left: 'T', right: 'O', value: 0 }],
  }
}

export function initialDoc(): Doc {
  const rulesA = makeRulesA()
  const rulesB = makeRulesB()
  return {
    font: makeDefaultFont(),
    text: SAMPLE_WORDS,
    activeVersion: 'A',
    versions: {
      A: { rules: rulesA, lastGood: rulesA },
      B: { rules: rulesB, lastGood: rulesB },
    },
  }
}
