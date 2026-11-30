import type { AcceptanceStep, PracticeConfig } from './types';

/**
 * 内置练习页 A：结构完整、行为符合键盘无障碍规则，整套步骤应全部通过。
 * 含分区导航（banner/navigation/main/complementary/contentinfo）、
 * 任务列表（组内方向键）、三层嵌套对话框、动态移除与隐藏控件。
 */
export const PASSING_CONFIG: PracticeConfig = {
  id: 'practice-pass',
  name: '练习页 A · 规范实现（应通过）',
  description:
    '分区导航 + 任务列表 + 三层嵌套弹窗；删除行会动态移除控件，另提供隐藏/恢复演示按钮。弹窗关闭按规则恢复焦点。',
  regions: [
    { id: 'r-header', label: '顶栏', role: 'banner' },
    { id: 'r-nav', label: '侧边导航', role: 'navigation' },
    { id: 'r-main', label: '任务列表', role: 'main' },
    { id: 'r-side', label: '筛选侧栏', role: 'complementary' },
    { id: 'r-footer', label: '页脚', role: 'contentinfo' },
    { id: 'r-dlg-new', label: '新建任务弹窗', role: 'group', dialogId: 'dlg-new' },
    { id: 'r-dlg-settings', label: '设置弹窗', role: 'group', dialogId: 'dlg-settings' },
    { id: 'r-dlg-advanced', label: '高级设置弹窗', role: 'group', dialogId: 'dlg-advanced' },
    { id: 'r-dlg-confirm', label: '删除确认弹窗', role: 'group', dialogId: 'dlg-confirm' },
  ],
  dialogs: [
    { id: 'dlg-new', label: '新建任务', childDialogIds: ['dlg-settings'] },
    { id: 'dlg-settings', label: '设置', childDialogIds: ['dlg-advanced'] },
    { id: 'dlg-advanced', label: '高级设置' },
    { id: 'dlg-confirm', label: '删除确认' },
  ],
  controls: [
    // 顶栏
    { id: 'btn-logo', label: '首页', type: 'button', regionId: 'r-header' },
    {
      id: 'btn-new',
      label: '新建任务',
      type: 'button',
      regionId: 'r-header',
      behavior: { opensDialog: 'dlg-new' },
    },
    { id: 'search-box', label: '搜索任务', type: 'textbox', regionId: 'r-header' },
    // 侧边导航
    { id: 'link-dash', label: '仪表盘', type: 'link', regionId: 'r-nav' },
    { id: 'link-tasks', label: '任务', type: 'link', regionId: 'r-nav' },
    { id: 'link-reports', label: '报表', type: 'link', regionId: 'r-nav' },
    // 任务列表（同组，↑/↓ 在行控件间移动）
    { id: 'task-1-link', label: '任务一：验收登录页', type: 'link', regionId: 'r-main', groupId: 'g-task' },
    {
      id: 'task-1-delete',
      label: '删除任务一',
      type: 'button',
      regionId: 'r-main',
      groupId: 'g-task',
      behavior: { opensDialog: 'dlg-confirm' },
    },
    { id: 'task-2-link', label: '任务二：导出报表', type: 'link', regionId: 'r-main', groupId: 'g-task' },
    {
      id: 'task-2-delete',
      label: '删除任务二',
      type: 'button',
      regionId: 'r-main',
      groupId: 'g-task',
      behavior: { opensDialog: 'dlg-confirm' },
    },
    { id: 'task-3-link', label: '任务三：权限梳理', type: 'link', regionId: 'r-main', groupId: 'g-task' },
    {
      id: 'task-3-delete',
      label: '删除任务三',
      type: 'button',
      regionId: 'r-main',
      groupId: 'g-task',
      behavior: { opensDialog: 'dlg-confirm' },
    },
    // 筛选侧栏（单选组，方向键切换）
    { id: 'filter-all', label: '全部任务', type: 'radio', regionId: 'r-side', groupId: 'g-filter' },
    { id: 'filter-mine', label: '我负责的', type: 'radio', regionId: 'r-side', groupId: 'g-filter' },
    { id: 'filter-done', label: '已完成', type: 'radio', regionId: 'r-side', groupId: 'g-filter' },
    {
      id: 'btn-hide',
      label: '隐藏第三行（演示）',
      type: 'button',
      regionId: 'r-side',
      behavior: { hideControls: ['task-3-link', 'task-3-delete'] },
    },
    {
      id: 'btn-unhide',
      label: '恢复第三行（演示）',
      type: 'button',
      regionId: 'r-side',
      behavior: { unhideControls: ['task-3-link', 'task-3-delete'] },
    },
    // 页脚
    { id: 'link-help', label: '帮助中心', type: 'link', regionId: 'r-footer' },
    { id: 'link-privacy', label: '隐私声明', type: 'link', regionId: 'r-footer' },
    // 新建任务弹窗
    { id: 'dlg-new-title', label: '任务名称', type: 'textbox', regionId: 'r-dlg-new' },
    {
      id: 'dlg-new-settings',
      label: '更多设置',
      type: 'button',
      regionId: 'r-dlg-new',
      behavior: { opensDialog: 'dlg-settings' },
    },
    { id: 'dlg-new-ok', label: '创建', type: 'button', regionId: 'r-dlg-new', behavior: { closeTopDialog: true } },
    {
      id: 'dlg-new-cancel',
      label: '取消',
      type: 'button',
      regionId: 'r-dlg-new',
      behavior: { closeTopDialog: true },
    },
    // 设置弹窗（二级）
    { id: 'dlg-set-urgent', label: '标记为紧急', type: 'checkbox', regionId: 'r-dlg-settings' },
    {
      id: 'dlg-set-advanced',
      label: '高级设置',
      type: 'button',
      regionId: 'r-dlg-settings',
      behavior: { opensDialog: 'dlg-advanced' },
    },
    {
      id: 'dlg-set-ok',
      label: '确定',
      type: 'button',
      regionId: 'r-dlg-settings',
      behavior: { closeTopDialog: true },
    },
    {
      id: 'dlg-set-cancel',
      label: '取消',
      type: 'button',
      regionId: 'r-dlg-settings',
      behavior: { closeTopDialog: true },
    },
    // 高级设置弹窗（三级）
    { id: 'dlg-adv-opt1', label: '方案甲', type: 'radio', regionId: 'r-dlg-advanced', groupId: 'g-adv' },
    { id: 'dlg-adv-opt2', label: '方案乙', type: 'radio', regionId: 'r-dlg-advanced', groupId: 'g-adv' },
    {
      id: 'dlg-adv-ok',
      label: '应用',
      type: 'button',
      regionId: 'r-dlg-advanced',
      behavior: { closeTopDialog: true },
    },
    // 删除确认弹窗（取消在前，避免破坏性操作成为初始焦点）
    {
      id: 'dlg-confirm-cancel',
      label: '再想想',
      type: 'button',
      regionId: 'r-dlg-confirm',
      behavior: { closeTopDialog: true },
    },
    {
      id: 'dlg-confirm-ok',
      label: '确认删除',
      type: 'button',
      regionId: 'r-dlg-confirm',
      behavior: {
        removeControls: ['task-2-link', 'task-2-delete'],
        closeTopDialog: true,
      },
    },
  ],
};

/**
 * 内置练习页 B：与 A 同构，但植入两处焦点丢失缺陷：
 * 1) 新建弹窗的“创建/取消”关闭后不恢复焦点；
 * 2) 删除确认弹窗确认后，行被移除且焦点落到 body。
 * 同步骤、同预期（预期仍按规则书写），运行时应暴露偏离。
 */
function buildFlawedConfig(source: PracticeConfig): PracticeConfig {
  return {
    ...source,
    id: 'practice-focus-loss',
    name: '练习页 B · 含焦点丢失缺陷（应暴露问题）',
    description:
      '结构与练习页 A 相同，但新建弹窗关闭后不归还焦点、删除行后焦点丢失，用于验证验收工具能定位第一处偏离。',
    builtinFlawed: true,
    controls: source.controls.map((c) => {
      if (c.id === 'dlg-new-ok' || c.id === 'dlg-new-cancel') {
        return { ...c, behavior: { closeTopDialog: true, closeTopDialogLoseFocus: true } };
      }
      if (c.id === 'dlg-confirm-ok') {
        return {
          ...c,
          behavior: {
            removeControls: ['task-2-link', 'task-2-delete'],
            closeTopDialog: true,
            closeTopDialogLoseFocus: true,
          },
        };
      }
      return c;
    }),
  };
}

export const FLAWED_CONFIG = buildFlawedConfig(PASSING_CONFIG);

export const BUILTIN_CONFIGS: PracticeConfig[] = [PASSING_CONFIG, FLAWED_CONFIG];

/**
 * 两套配置同构，共用一份步骤（预期始终按“正确规则”书写）。
 * 在 A 上全部通过，在 B 上首次偏离出现在新建弹窗关闭处。
 */
export function buildSeededSteps(): AcceptanceStep[] {
  return [
    {
      id: 'step-01',
      title: 'Enter 打开新建弹窗，焦点进入首个输入框',
      startControlId: 'btn-new',
      action: 'Enter',
      expectedControlId: 'dlg-new-title',
      expectedRegionId: 'r-dlg-new',
    },
    {
      id: 'step-02',
      title: '弹窗内 Tab 到“更多设置”',
      startControlId: 'dlg-new-title',
      action: 'Tab',
      expectedControlId: 'dlg-new-settings',
      expectedRegionId: 'r-dlg-new',
    },
    {
      id: 'step-03',
      title: 'Enter 打开二级设置弹窗',
      startControlId: 'dlg-new-settings',
      action: 'Enter',
      expectedControlId: 'dlg-set-urgent',
      expectedRegionId: 'r-dlg-settings',
    },
    {
      id: 'step-04',
      title: 'Tab 到“高级设置”按钮',
      startControlId: 'dlg-set-urgent',
      action: 'Tab',
      expectedControlId: 'dlg-set-advanced',
      expectedRegionId: 'r-dlg-settings',
    },
    {
      id: 'step-05',
      title: 'Enter 打开三级高级设置弹窗',
      startControlId: 'dlg-set-advanced',
      action: 'Enter',
      expectedControlId: 'dlg-adv-opt1',
      expectedRegionId: 'r-dlg-advanced',
    },
    {
      id: 'step-06',
      title: '方向键在单选组内下移',
      startControlId: 'dlg-adv-opt1',
      action: 'ArrowDown',
      expectedControlId: 'dlg-adv-opt2',
      expectedRegionId: 'r-dlg-advanced',
    },
    {
      id: 'step-07',
      title: 'Tab 到“应用”按钮',
      startControlId: 'dlg-adv-opt2',
      action: 'Tab',
      expectedControlId: 'dlg-adv-ok',
      expectedRegionId: 'r-dlg-advanced',
    },
    {
      id: 'step-08',
      title: '关闭三级弹窗，焦点归还触发者“高级设置”',
      startControlId: 'dlg-adv-ok',
      action: 'Enter',
      expectedControlId: 'dlg-set-advanced',
      expectedRegionId: 'r-dlg-settings',
    },
    {
      id: 'step-09',
      title: '关闭二级弹窗，焦点归还“更多设置”',
      startControlId: 'dlg-set-ok',
      action: 'Enter',
      expectedControlId: 'dlg-new-settings',
      expectedRegionId: 'r-dlg-new',
    },
    {
      id: 'step-10',
      title: '关闭新建弹窗，焦点归还顶栏“新建任务”',
      startControlId: 'dlg-new-cancel',
      action: 'Enter',
      expectedControlId: 'btn-new',
      expectedRegionId: 'r-header',
    },
    {
      id: 'step-11',
      title: 'F6 从侧边导航跳到下一分区（任务列表）',
      startControlId: 'link-tasks',
      action: 'F6',
      expectedControlId: 'task-1-link',
      expectedRegionId: 'r-main',
    },
    {
      id: 'step-12',
      title: 'Enter 触发删除，打开确认弹窗',
      startControlId: 'task-2-delete',
      action: 'Enter',
      expectedControlId: 'dlg-confirm-cancel',
      expectedRegionId: 'r-dlg-confirm',
    },
    {
      id: 'step-13',
      title: 'Tab 到“确认删除”',
      startControlId: 'dlg-confirm-cancel',
      action: 'Tab',
      expectedControlId: 'dlg-confirm-ok',
      expectedRegionId: 'r-dlg-confirm',
    },
    {
      id: 'step-14',
      title: '确认删除：原触发控件已消失，焦点落到规则规定的替代位置',
      startControlId: 'dlg-confirm-ok',
      action: 'Enter',
      expectedControlId: 'task-3-link',
      expectedRegionId: 'r-main',
      note: '触发者 task-2-delete 随行动态移除，按 WAI-ARIA 规则取其文档顺序之后的下一个可聚焦控件',
    },
    {
      id: 'step-15',
      title: '激活演示按钮，隐藏第三行控件',
      startControlId: 'btn-hide',
      action: 'Enter',
      expectedControlId: 'btn-hide',
      expectedRegionId: 'r-side',
    },
    {
      id: 'step-16',
      title: 'Tab 跳过被隐藏/移除的控件，进入筛选侧栏',
      startControlId: 'task-1-delete',
      action: 'Tab',
      expectedControlId: 'filter-all',
      expectedRegionId: 'r-side',
    },
    {
      id: 'step-17',
      title: '恢复第三行控件',
      startControlId: 'btn-unhide',
      action: 'Enter',
      expectedControlId: 'btn-unhide',
      expectedRegionId: 'r-side',
    },
    {
      id: 'step-18',
      title: '末位控件再按 Tab：动作无作用，焦点不动',
      startControlId: 'link-privacy',
      action: 'Tab',
      expectedControlId: 'link-privacy',
      expectedRegionId: 'r-footer',
    },
    {
      id: 'step-19',
      title: '无弹窗时按 Escape：动作无作用',
      startControlId: 'search-box',
      action: 'Escape',
      expectedControlId: 'search-box',
      expectedRegionId: 'r-header',
    },
  ];
}
