import type { TermRule } from './types'

/**
 * 术语表（假数据）。
 * 规则允许按“章节类型”和“语言”限定适用范围；多條规则可以相互重叠，
 * 每一条命中的判定过程都会记录在 Hit.trace 中，便于回查。
 */
export const TERM_RULES: TermRule[] = [
  {
    id: 'zh-account-global',
    label: '账号',
    language: 'zh',
    sectionTypes: 'all',
    priority: 10,
    preferred: '账号',
    variants: [
      { text: '帐号', status: 'replace', note: '旧写法，统一为“账号”' },
      { text: '帐户', status: 'replace' },
      {
        text: '账户',
        status: 'replace',
        note: '法律语境例外，见 zh-account-legal 规则',
      },
    ],
    note: '通用帮助文档中的登录身份统一叫“账号”。',
  },
  {
    id: 'zh-account-legal',
    label: '账户（法律语境）',
    language: 'zh',
    sectionTypes: ['legal'],
    priority: 25,
    preferred: '账户',
    variants: [
      { text: '账号', status: 'replace', note: '法律文本中应写“账户”' },
      { text: '帐号', status: 'replace', note: '法律文本中应写“账户”' },
    ],
    note: '与通用规则在“账号/账户”上同位置重叠，但范围更窄、优先级更高。',
  },
  {
    id: 'zh-console',
    label: '控制台',
    language: 'zh',
    sectionTypes: 'all',
    priority: 12,
    preferred: '控制台',
    variants: [
      { text: '后台', status: 'allowed', note: '旧用户熟悉，允许保留' },
      { text: '控制面板', status: 'replace', note: '与“面板”类术语易混淆' },
    ],
  },
  {
    id: 'zh-dev-console',
    label: '开发者控制台',
    language: 'zh',
    sectionTypes: ['developer'],
    priority: 26,
    preferred: '开发者控制台',
    variants: [
      { text: '开发者后台', status: 'replace' },
      { text: '开发控制台', status: 'replace' },
    ],
    note: '包含短术语“控制台”，长匹配优先。',
  },
  {
    id: 'zh-dashboard',
    label: '数据面板',
    language: 'zh',
    sectionTypes: 'all',
    priority: 14,
    preferred: '数据面板',
    variants: [
      { text: '数据看板', status: 'replace', note: '统一为“数据面板”' },
      { text: '仪表盘', status: 'replace', note: '统一为“数据面板”' },
    ],
  },
  {
    id: 'zh-panel',
    label: '面板',
    language: 'zh',
    sectionTypes: 'all',
    priority: 8,
    preferred: '面板',
    variants: [{ text: '看板', status: 'replace', note: '统一为“面板”' }],
    note: '短术语，常嵌在“数据看板”等更长匹配中。',
  },
  {
    id: 'zh-workspace',
    label: '工作区',
    language: 'zh',
    sectionTypes: 'all',
    priority: 10,
    preferred: '工作区',
    variants: [
      { text: '空间', status: 'replace', note: '统一为“工作区”' },
      { text: '团队空间', status: 'replace', note: '长匹配优先于“空间”' },
    ],
  },
  {
    id: 'zh-kb',
    label: '知识库',
    language: 'zh',
    sectionTypes: ['developer'],
    priority: 18,
    preferred: '知识库',
    variants: [
      {
        text: 'KB',
        status: 'parenthetical',
        note: '仅在“知识库（KB）”这类括号内允许；括号外写全称',
      },
    ],
    note: '括号内特许简写与括号外普通缩写分开判定。',
  },
  {
    id: 'zh-notify',
    label: '通知策略',
    language: 'zh',
    sectionTypes: 'all',
    priority: 10,
    preferred: '通知策略',
    variants: [
      { text: '通知偏好', status: 'replace', note: '统一为“通知策略”' },
      { text: '通知设置', status: 'replace', note: '统一为“通知策略”' },
    ],
  },
  {
    id: 'en-dashboard',
    label: 'dashboard',
    language: 'en',
    sectionTypes: ['developer'],
    priority: 15,
    preferred: 'dashboard',
    variants: [{ text: 'dash board', status: 'replace' }],
  },
  {
    id: 'en-admin-dashboard',
    label: 'admin dashboard',
    language: 'en',
    sectionTypes: ['developer'],
    priority: 28,
    preferred: 'admin dashboard',
    variants: [{ text: 'admin console', status: 'replace' }],
    note: '长匹配包含短术语 dashboard。',
  },
  {
    id: 'en-app',
    label: 'app',
    language: 'en',
    sectionTypes: ['developer'],
    priority: 10,
    preferred: 'app',
    variants: [
      { text: 'application', status: 'replace' },
      { text: 'applications', status: 'replace' },
    ],
  },
  {
    id: 'en-workspace',
    label: 'workspace',
    language: 'en',
    sectionTypes: 'all',
    priority: 10,
    preferred: 'workspace',
    variants: [{ text: 'team space', status: 'replace' }],
  },
  {
    id: 'en-sign-in',
    label: 'sign in',
    language: 'en',
    sectionTypes: ['guide'],
    priority: 12,
    preferred: 'sign in',
    variants: [
      { text: 'log in', status: 'replace' },
      { text: 'login', status: 'replace' },
    ],
  },
]
