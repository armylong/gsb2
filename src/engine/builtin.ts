import type { Exercise } from './types'

/**
 * 内置短练习：先按角色分流（研发 / 产品两条互斥分支），
 * 再到一道多选题汇合。另附一条故意配置错误、永远到不了的讲解，
 * 用于在编辑器中演示不可达诊断。
 */
export function builtinExercise(): Exercise {
  return {
    title: '示例练习：工程团队培训分流',
    questions: [
      {
        id: 'q1',
        type: 'single',
        title: '你目前的主要角色是？',
        options: [
          { id: 'q1a', text: '研发' },
          { id: 'q1b', text: '产品' },
        ],
        visibleWhen: null,
      },
      {
        id: 'q2',
        type: 'single',
        title: '你日常主要使用哪门语言？（研发分支）',
        options: [
          { id: 'q2a', text: 'TypeScript' },
          { id: 'q2b', text: 'Python' },
        ],
        visibleWhen: {
          conjunction: 'all',
          predicates: [{ questionId: 'q1', optionIds: ['q1a'] }],
        },
      },
      {
        id: 'q3',
        type: 'single',
        title: '你日常最主要的产出是？（产品分支）',
        options: [
          { id: 'q3a', text: 'PRD 文档' },
          { id: 'q3b', text: '交互原型' },
        ],
        visibleWhen: {
          conjunction: 'all',
          predicates: [{ questionId: 'q1', optionIds: ['q1b'] }],
        },
      },
      {
        id: 'q4',
        type: 'multi',
        title: '（汇合题）你关注哪些主题？多选可不选，直接留空进入下一题',
        options: [
          { id: 'q4a', text: '工程化' },
          { id: 'q4b', text: '团队协作' },
          { id: 'q4c', text: '数据合规' },
        ],
        visibleWhen: null,
      },
    ],
    explanations: [
      {
        id: 'e1',
        anchorQuestionId: 'q2',
        title: '研发分支讲解',
        body: '无论用 TypeScript 还是 Python，工程化能力都是共同底座。',
        visibleWhen: {
          conjunction: 'any',
          predicates: [{ questionId: 'q2', optionIds: ['q2a', 'q2b'] }],
        },
      },
      {
        id: 'e2',
        anchorQuestionId: 'q3',
        title: '产品分支讲解',
        body: 'PRD 与原型都需要可验证的验收标准，避免需求在交付中走样。',
        visibleWhen: {
          conjunction: 'all',
          predicates: [{ questionId: 'q1', optionIds: ['q1b'] }],
        },
      },
      {
        id: 'e3',
        anchorQuestionId: 'q4',
        title: '研发 × 工程化加餐（全满足条件）',
        body: '研发同学关注工程化时，推荐先看流水线与类型安全两章。',
        visibleWhen: {
          conjunction: 'all',
          predicates: [
            { questionId: 'q1', optionIds: ['q1a'] },
            { questionId: 'q4', optionIds: ['q4a'] },
          ],
        },
      },
      {
        id: 'e4',
        anchorQuestionId: 'q4',
        title: '汇合通用讲解（满足其一即可）',
        body: '选 TypeScript 的研发或写 PRD 的产品，都建议阅读“接口契约”一节。',
        visibleWhen: {
          conjunction: 'any',
          predicates: [
            { questionId: 'q2', optionIds: ['q2a'] },
            { questionId: 'q3', optionIds: ['q3a'] },
          ],
        },
      },
      {
        id: 'e5',
        anchorQuestionId: 'q4',
        title: '【示例诊断】永远到不了的讲解',
        body: '它要求“角色是产品”且“研发分支的语言题选了 TypeScript”，而这两件事互斥。',
        visibleWhen: {
          conjunction: 'all',
          predicates: [
            { questionId: 'q1', optionIds: ['q1b'] },
            { questionId: 'q2', optionIds: ['q2a'] },
          ],
        },
      },
    ],
  }
}
