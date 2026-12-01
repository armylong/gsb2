import type { Corpus } from './types'

/**
 * 假帮助文本。设计上刻意覆盖：
 * - 同词跨语境（“账号/账户”在 guide 与 legal 里判定不同）
 * - 长词嵌短词（“数据看板”里嵌有“看板”；“开发者后台”里嵌有“后台”）
 * - 括号内特许简写（“知识库（KB）”合法，“KB 入口”不合法）
 * - 同一句在多个段落重复出现
 * - 便于构造人工改文冲突（段落文字在应用前被手动改动）
 */
export const CORPUS: Corpus = {
  version: 'fixture-2026-12',
  sections: [
    {
      id: 'sec-guide-login',
      type: 'guide',
      title: '登录与入门',
      paragraphs: [
        {
          id: 'p-ready',
          sectionId: 'sec-guide-login',
          title: '准备工作',
          lang: 'zh',
          text: '开始之前，请确认你的帐号已加入团队空间，并能在后台找到入口。',
        },
        {
          id: 'p-signin',
          sectionId: 'sec-guide-login',
          title: '登录步骤',
          lang: 'zh',
          text: '打开控制面板后使用帐号登录；登录成功后，页面顶部会显示工作区切换入口。',
        },
        {
          id: 'p-signin-repeat',
          sectionId: 'sec-guide-login',
          title: '登录步骤（重复说明）',
          lang: 'zh',
          text: '打开控制面板后使用帐号登录；登录成功后，页面顶部会显示工作区切换入口。',
        },
        {
          id: 'p-analytics',
          sectionId: 'sec-guide-login',
          title: '查看数据',
          lang: 'zh',
          text: '在数据看板里可以查看用量；若看板为空，请检查空间权限。',
        },
        {
          id: 'p-notify',
          sectionId: 'sec-guide-login',
          title: '通知',
          lang: 'zh',
          text: '通知偏好会跟随帐号同步，团队空间内的成员也能看到同一套通知设置。',
        },
        {
          id: 'p-workspace',
          sectionId: 'sec-guide-login',
          title: '工作区管理',
          lang: 'zh',
          text: '每个团队空间都可以转为个人空间；空间之间互不影响。',
        },
        {
          id: 'p-ready-account',
          sectionId: 'sec-guide-login',
          title: '账户异常',
          lang: 'zh',
          text: '若你的账户出现异常，请在控制台提交工单；工单会同时同步到通知设置。',
        },
        {
          id: 'p-en-signin',
          sectionId: 'sec-guide-login',
          title: 'Sign in (EN)',
          lang: 'en',
          text: 'To log in, open the applications menu, then choose the team space you want to use.',
        },
      ],
    },
    {
      id: 'sec-developer',
      type: 'developer',
      title: '开放接口',
      paragraphs: [
        {
          id: 'p-dev-console',
          sectionId: 'sec-developer',
          title: '开发者入口',
          lang: 'zh',
          text: '所有应用都在开发者后台创建；进入开发控制台后，可以看到应用密钥与回调地址。',
        },
        {
          id: 'p-kb',
          sectionId: 'sec-developer',
          title: '知识库',
          lang: 'zh',
          text: '文档会同步到知识库（KB）；在 KB 入口里可以检索历史版本。',
        },
        {
          id: 'p-admin',
          sectionId: 'sec-developer',
          title: '管理后台',
          lang: 'zh',
          text: '管理员在后台可以查看数据看板，并在仪表盘上切换默认空间。',
        },
        {
          id: 'p-en-dash',
          sectionId: 'sec-developer',
          title: 'Dashboard (EN)',
          lang: 'en',
          text: 'The admin dashboard embeds the dash board widget for every application.',
        },
      ],
    },
    {
      id: 'sec-legal',
      type: 'legal',
      title: '服务条款',
      paragraphs: [
        {
          id: 'p-legal-account',
          sectionId: 'sec-legal',
          title: '账户与身份',
          lang: 'zh',
          text: '用户应妥善保管其账户凭据；如账户被他人使用，请立即通过后台提交申诉。',
        },
        {
          id: 'p-legal-repeat',
          sectionId: 'sec-legal',
          title: '账户与身份（重复）',
          lang: 'zh',
          text: '用户应妥善保管其账户凭据；如账户被他人使用，请立即通过后台提交申诉。',
        },
        {
          id: 'p-legal-scope',
          sectionId: 'sec-legal',
          title: '适用范围',
          lang: 'zh',
          text: '本条款适用于你所在的空间及关联帐号；团队空间中的管理员另有约定。',
        },
      ],
    },
    {
      id: 'sec-release',
      type: 'release',
      title: '版本更新',
      paragraphs: [
        {
          id: 'p-release',
          sectionId: 'sec-release',
          title: '2.14 版本',
          lang: 'zh',
          text: '本次更新把控制面板更名为数据面板，并调整了帐号登录流程。',
        },
        {
          id: 'p-release-en',
          sectionId: 'sec-release',
          title: '2.14 (EN)',
          lang: 'en',
          text: 'This release renames the dash board and updates how you log in.',
        },
      ],
    },
  ],
}

export function cloneCorpus(corpus: Corpus): Corpus {
  return JSON.parse(JSON.stringify(corpus)) as Corpus
}
