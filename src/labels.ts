import type { Decision, HitKind, SectionType } from './core/types'

export const SECTION_TYPES: SectionType[] = ['guide', 'developer', 'release', 'legal']

export const SECTION_LABELS: Record<SectionType, string> = {
  guide: '入门指南',
  developer: '开发者文档',
  release: '发布说明',
  legal: '法律条款',
}

export const KIND_LABELS: Record<HitKind, string> = {
  preferred: '首选写法',
  allowed: '允许保留',
  replace: '应替换',
  parenthetical: '括号内特许',
  nested: '长词内嵌',
}

export const KIND_HINTS: Record<HitKind, string> = {
  preferred: '已经使用术语表首选写法',
  allowed: '可以接受，但不是首选；可保留或替换',
  replace: '与当前章节/语言的首选写法不一致',
  parenthetical: '括号内简写，且紧跟首选全称，属特许用法',
  nested: '落在更长的命中内部，不单独处理',
}

export const DECISION_STATUS_LABELS: Record<Decision['status'], string> = {
  pending: '待应用',
  applied: '已批改',
  kept: '已保留',
}

export function sectionLabel(type: SectionType): string {
  return SECTION_LABELS[type]
}

export function kindLabel(kind: HitKind): string {
  return KIND_LABELS[kind]
}
