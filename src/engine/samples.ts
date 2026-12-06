// 可直接拖窄演示的样本文本。

export interface Sample {
  name: string
  note: string
  text: string
}

export const SAMPLES: Sample[] = [
  {
    name: '1. 连挪两行的长词',
    note: '拖到很窄时，demonstration 要连续断两次、占满三行才排得下。',
    text: `The typography class watched a long demonstration of narrow-column hyphenation. Every demonstration in the manuscript showed how a word must move twice before the column settles, and the second demonstration made the rule obvious.`,
  },
  {
    name: '2. 原文连字符与临时连字符',
    note: 'well-known 与 editor-in-chief 的连字符是原文就有的；hyphenation 的断点来自内置词表。',
    text: `A well-known editor-in-chief opened the hyphenation workshop. Her well-known rule was simple: keep the original hyphen, but mark every added line-end hyphen separately, so the proof never confuses manuscript marks with composition marks.`,
  },
  {
    name: '3. 必须留在一起的编号',
    note: '(3)、§12、No. 7 不可断；超长编号 §2026-00171-48171 在最窄栏里没有合法断点，会整段标红。',
    text: `Rule (3) forbids splitting a reference number. See §12 and No. 7 in the manuscript: when the column is too narrow, the whole number must stay together and the proof flags the one place where no legal break exists instead of inventing one. The audit trail §2026-00171-48171 demonstrates that state.`,
  },
  {
    name: '4. 多段落综合稿',
    note: '包含段落分隔、硬连字符、词表词与编号；复制时段落空行一并还原。',
    text: `Paragraph one introduces the justification grid and its measure. The column width changes the rhythm of every line.

Paragraph two returns to the self-evident case: a narrow measure forces hyphenation, while a wide measure absorbs the same words without a single added mark.

Paragraph three lists items (1), (2) and (12), plus the co-published cross-reference in Fig. 4, to test unbreakable runs beside ordinary copy.`,
  },
]
