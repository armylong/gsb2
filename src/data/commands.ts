/**
 * 命令注册表：
 * - COMMON_COMMANDS：全站常用（任意页面可用），含 10 个页面直达、主题、侧栏、打印、
 *   同名「导出手册」的本站版本、竞态演示、目录故障开关、快捷键帮助等；
 * - PAGE_ACTION_COMMANDS：两个示例页（home / equipment）的专属动作命令；
 * - getPageCommands(pageId)：页面专属命令 + 由文档章节自动生成的「跳转到本节」命令，
 *   因此每个文档页的「当前页可用」分组都有内容。
 * 所有命令（含其他页面的专属命令）都进 COMMAND_REGISTRY，供最近执行记录解析出处与可用性。
 */
import type { Command } from '../types';
import { DOC_PAGES, getPageSections } from './docs';

const SOURCE_COMMON = { kind: 'common' as const, label: '本站常用' };

/** 10 个文档页的直达命令：输入页面名里的一两个字即可翻到对应页。 */
const navigationCommands: Command[] = Object.values(DOC_PAGES).map((page) => ({
  id: `common-goto-${page.id}`,
  title: `前往：${page.title}`,
  aliases: [...page.aliases, `goto ${page.id}`, '打开页面', '去这个页'],
  keywords: [page.group, page.summary],
  description: `切换到说明站页面《${page.title}》（${page.group}分组）：${page.summary}`,
  source: SOURCE_COMMON,
  action: { type: 'navigate', pageId: page.id },
  icon: page.icon,
  hint: '跳转',
}));

export const COMMON_COMMANDS: Command[] = [
  ...navigationCommands,

  {
    id: 'common-shortcuts-help',
    title: '查看键盘快捷键',
    aliases: ['快捷键', '键盘', '帮助', 'help', 'shortcuts', 'keyboard', '怎么用面板'],
    keywords: ['⌘K', 'Ctrl+K', '上下键', '回车', 'Esc', '使用说明'],
    description: '打开快捷键与演示说明弹窗：面板开关、选择、执行、清空与竞态演示入口。',
    source: SOURCE_COMMON,
    action: { type: 'open-help' },
    icon: '⌨️',
  },
  {
    id: 'common-toggle-theme',
    title: '切换深色 / 浅色主题',
    aliases: ['深色', '暗色', '夜间模式', '浅色', '主题', 'dark', 'light', 'theme', '外观'],
    keywords: ['颜色', '护眼', '黑底', '白底'],
    description: '在暖纸浅色与工坊深色之间切换，全站立即生效并记住偏好。',
    source: SOURCE_COMMON,
    action: { type: 'theme-toggle' },
    icon: '🌗',
  },
  {
    id: 'common-toggle-sidebar',
    title: '折叠 / 展开侧边导航',
    aliases: ['侧边栏', '侧栏', '导航', '菜单', '折叠', 'sidebar', 'collapse', 'menu'],
    keywords: ['目录', '导航树', '收起'],
    description: '收起或展开左侧文档导航，给正文留出更宽的阅读区域。',
    source: SOURCE_COMMON,
    action: { type: 'sidebar-toggle' },
    icon: '🧭',
  },
  {
    id: 'common-back-to-top',
    title: '回到本页顶部',
    aliases: ['回顶', '顶部', '回到开头', 'top', 'scroll top', 'back to top'],
    keywords: ['滚动', '开头', '页首'],
    description: '平滑滚动到当前页面顶部。',
    source: SOURCE_COMMON,
    action: { type: 'scroll-top' },
    icon: '⬆️',
  },
  {
    id: 'common-copy-link',
    title: '复制本页链接',
    aliases: ['复制链接', '本页地址', '分享链接', 'copy link', 'url', '链接'],
    keywords: ['分享', '网址', '地址', 'clipboard'],
    description: '把当前文档页的完整地址复制到剪贴板，发给同事可直接打开同一页。',
    source: SOURCE_COMMON,
    action: { type: 'copy-page-link' },
    icon: '🔗',
  },

  // —— 同名命令对（需求 6）：与目录 dir-export-handbook 都叫「导出手册」，动作完全不同 ——
  {
    id: 'common-export-handbook',
    title: '导出手册',
    aliases: ['打印', '打印本页', '另存为 PDF', 'export', 'pdf', 'print', '导出当前页'],
    keywords: ['导出', '手册', 'PDF', '打印', '纸质版'],
    description: '本站动作：调起浏览器打印对话框，把当前说明页打印或「另存为 PDF」。与目录里的同名命令不是一回事。',
    source: SOURCE_COMMON,
    action: { type: 'print-page' },
    icon: '🖨️',
    hint: '本站 · 打印',
  },

  {
    id: 'common-race-demo',
    title: '运行竞态演示：慢结果迟到',
    aliases: ['竞态', 'race', 'race demo', '慢查询', '慢结果', '迟到', '时序', '过期结果', '演示'],
    keywords: ['abort', '轮次', '守卫', '覆盖', '旧搜索', 'demo', '验收'],
    description:
      '自动发起 2.6 秒的慢查询 race-slow，0.7 秒后改发「设备」快查询；快结果先渲染，慢响应回来时被轮次守卫丢弃。底部时序日志可看全过程。',
    source: SOURCE_COMMON,
    action: { type: 'race-demo' },
    icon: '⏱️',
    keepOpen: true,
    hint: '演示',
  },
  {
    id: 'common-directory-fault',
    title: '模拟目录服务故障 / 恢复',
    aliases: ['目录故障', '目录挂了', '断网', '故障开关', '失败样例', 'fault', 'offline', '模拟失败', '恢复目录'],
    keywords: ['重试', '错误态', '降级', 'directory down', '演练'],
    description: '打开后模拟目录接口全部失败：目录组显示错误与「重试目录」，本站三组命令照常可用；再执行一次恢复。',
    source: SOURCE_COMMON,
    action: { type: 'directory-fault-toggle' },
    icon: '🧯',
    keepOpen: true,
    hint: '开关',
  },
];

/** 「工坊总览」页专属命令（离开该页即不可执行，最近记录里会当场提示）。 */
const HOME_COMMANDS: Command[] = [
  {
    id: 'page-home-copy-duty',
    title: '复制今日值班表',
    aliases: ['值班表', '今日值班', '排班', 'duty', 'schedule copy', '复制排班'],
    keywords: ['home', '总览', '排程', '值班', '林师傅', '周安全员'],
    description: '把首页今天四个时段的排程与负责人整理成文本复制到剪贴板。',
    source: { kind: 'page', pageId: 'home', label: '当前页 · 工坊总览' },
    pageId: 'home',
    action: { type: 'home-copy-duty' },
    icon: '📋',
  },
  {
    id: 'page-home-mark-read',
    title: '把今日排程全部标为已读',
    aliases: ['排程已读', '全部已读', '标记已读', 'mark read', 'schedule read'],
    keywords: ['home', '总览', '排程', '阅读状态', '进度'],
    description: '把首页「今日排程」四条安排一次性标记为已读，卡片上的进度与圆点立即变化。',
    source: { kind: 'page', pageId: 'home', label: '当前页 · 工坊总览' },
    pageId: 'home',
    action: { type: 'home-mark-all-read' },
    icon: '✅',
  },
  {
    id: 'page-home-reset-read',
    title: '重置今日排程阅读状态',
    aliases: ['重置排程', '清空已读', '未读', 'reset schedule'],
    keywords: ['home', '总览', '排程', '重置'],
    description: '把今日排程的阅读标记全部清空，恢复成未读状态。',
    source: { kind: 'page', pageId: 'home', label: '当前页 · 工坊总览' },
    pageId: 'home',
    action: { type: 'home-reset-read' },
    icon: '↺',
  },
];

/** 「设备管理」页专属命令。 */
const EQUIPMENT_COMMANDS: Command[] = [
  {
    id: 'page-equip-filter-available',
    title: '设备列表：只看可用设备',
    aliases: ['筛选可用', '只看可用', '可用设备', 'filter available', '正常设备'],
    keywords: ['设备', '台账', '筛选', '状态', 'available'],
    description: '把设备台账筛选器切到「可用」，表格只剩状态为可用的设备。',
    source: { kind: 'page', pageId: 'equipment', label: '当前页 · 设备管理' },
    pageId: 'equipment',
    action: { type: 'equip-filter', filter: 'available' },
    icon: '🟢',
  },
  {
    id: 'page-equip-filter-maintenance',
    title: '设备列表：只看维护中',
    aliases: ['筛选维护', '维护中设备', '保养中', 'filter maintenance', '停用设备'],
    keywords: ['设备', '台账', '筛选', '维修', 'maintenance'],
    description: '把设备台账筛选器切到「维护中」，查看正在保养 / 维修的设备。',
    source: { kind: 'page', pageId: 'equipment', label: '当前页 · 设备管理' },
    pageId: 'equipment',
    action: { type: 'equip-filter', filter: 'maintenance' },
    icon: '🟡',
  },
  {
    id: 'page-equip-filter-all',
    title: '设备列表：显示全部设备',
    aliases: ['显示全部', '重置筛选', '所有设备', 'filter all', '清除筛选'],
    keywords: ['设备', '台账', '筛选', '全部', 'reset'],
    description: '清除状态筛选，设备台账恢复显示全部 6 台设备。',
    source: { kind: 'page', pageId: 'equipment', label: '当前页 · 设备管理' },
    pageId: 'equipment',
    action: { type: 'equip-filter', filter: 'all' },
    icon: '📦',
  },
  {
    id: 'page-equip-inspect',
    title: '开始一轮设备巡检',
    aliases: ['开始巡检', '运行巡检', '巡检', 'inspect', 'run inspection', '设备检查'],
    keywords: ['设备', '巡检清单', '进度', '日志', '安检'],
    description: '按巡检清单模拟一轮约 2.4 秒的巡检：设备页出现进度条与日志，完成后写入巡检记录并弹出回执。',
    source: { kind: 'page', pageId: 'equipment', label: '当前页 · 设备管理' },
    pageId: 'equipment',
    action: { type: 'equip-inspect' },
    icon: '🔍',
  },
  {
    id: 'page-equip-check-all',
    title: '巡检清单：全部勾选',
    aliases: ['勾选全部', '清单全选', '完成清单', 'check all'],
    keywords: ['设备', '巡检清单', '勾选', 'checkbox'],
    description: '把设备页巡检清单的 5 个检查项全部勾选，进度条同步到 100%（不替代巡检流程）。',
    source: { kind: 'page', pageId: 'equipment', label: '当前页 · 设备管理' },
    pageId: 'equipment',
    action: { type: 'equip-check-all' },
    icon: '☑️',
  },
  {
    id: 'page-equip-reset-checks',
    title: '巡检清单：重置勾选',
    aliases: ['重置清单', '取消勾选', '清空清单', 'reset checks'],
    keywords: ['设备', '巡检清单', '重置'],
    description: '清空巡检清单的全部勾选状态。',
    source: { kind: 'page', pageId: 'equipment', label: '当前页 · 设备管理' },
    pageId: 'equipment',
    action: { type: 'equip-reset-checks' },
    icon: '⬜',
  },
  {
    id: 'page-equip-copy-ledger',
    title: '复制设备台账编号',
    aliases: ['复制台账', '台账编号', '设备编号', 'copy ledger', '设备清单编号'],
    keywords: ['设备', '台账', '编号', '复制', 'GSB-EQ'],
    description: '把 6 台设备的编号与名称整理成文本复制到剪贴板，方便报修或盘点。',
    source: { kind: 'page', pageId: 'equipment', label: '当前页 · 设备管理' },
    pageId: 'equipment',
    action: { type: 'equip-copy-ledger' },
    icon: '🔖',
  },
];

const PAGE_ACTION_COMMANDS: Record<string, Command[]> = {
  home: HOME_COMMANDS,
  equipment: EQUIPMENT_COMMANDS,
};

/** 生成某一页的「跳转到本节」命令（章节来自文档数据，保证任意页面都有当前页命令）。 */
function sectionCommands(pageId: string): Command[] {
  const page = DOC_PAGES[pageId];
  if (!page) return [];
  return getPageSections(pageId).map((section) => ({
    id: `page-${pageId}-section-${section.id}`,
    title: `跳转到本节：${section.title}`,
    aliases: [section.title, '本节', '章节', '锚点', 'scroll to section', 'jump'],
    keywords: [page.title, page.group, '本页目录'],
    description: `在《${page.title}》内平滑滚动到「${section.title}」章节。`,
    source: { kind: 'page' as const, pageId, label: `当前页 · ${page.title}` },
    pageId,
    action: { type: 'scroll-section', pageId, sectionId: section.id, heading: section.title },
    icon: '📑',
  }));
}

/** 面板「当前页可用」分组使用的命令列表。 */
export function getPageCommands(pageId: string): Command[] {
  return [...(PAGE_ACTION_COMMANDS[pageId] ?? []), ...sectionCommands(pageId)];
}

/** 全量注册表：最近记录里的任意命令都能解析出定义与出处。 */
export const ALL_COMMANDS: Command[] = [
  ...COMMON_COMMANDS,
  ...Object.keys(DOC_PAGES).flatMap((pageId) => getPageCommands(pageId)),
];

export const COMMAND_REGISTRY: Map<string, Command> = new Map(ALL_COMMANDS.map((c) => [c.id, c]));
