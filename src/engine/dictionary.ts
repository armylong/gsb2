// 内置的少量单词断点表。
// 约定：用 U+00AD 软连字符（SHY）标注建议断点，例如 "hy­phen­ation"。
// 表里只放没有硬连字符的普通词；带硬连字符的词由引擎按连字符自动生成断点。

export const BREAK_DICTIONARY: Record<string, string> = {
  hyphenation: 'hy­phen­ation',
  typography: 'ty­pog­ra­phy',
  demonstration: 'dem­on­stra­tion',
  international: 'in­ter­na­tion­al',
  composition: 'com­po­si­tion',
  justification: 'jus­ti­fi­ca­tion',
  manuscript: 'man­u­script',
  paragraph: 'para­graph',
  column: 'col­umn',
  measure: 'mea­sure',
}

/** 软连字符 U+00AD */
export const SHY = '­'
