import { describe, expect, it } from 'vitest';
import { PageRuntime } from '../core/PageRuntime';
import { FLAWED_CONFIG, PASSING_CONFIG } from '../core/practiceConfigs';

describe('PageRuntime · 基础焦点与分区', () => {
  it('Tab 按文档顺序在可达控件间移动，末位再按 Tab 判定为动作无作用', () => {
    const runtime = new PageRuntime(PASSING_CONFIG);
    runtime.setFocus('link-privacy');
    const frame = runtime.executeAction('Tab');
    expect(frame.outcome).toBe('no-effect');
    expect(frame.after.focusControlId).toBe('link-privacy');

    const back = runtime.executeAction('Shift+Tab');
    expect(back.after.focusControlId).toBe('link-help');
  });

  it('F6 跨分区移动并判定为 region-moved', () => {
    const runtime = new PageRuntime(PASSING_CONFIG);
    runtime.setFocus('link-tasks');
    const frame = runtime.executeAction('F6');
    expect(frame.outcome).toBe('region-moved');
    expect(frame.after.regionId).toBe('r-main');
    expect(frame.after.focusControlId).toBe('task-1-link');
  });

  it('方向键仅在同组控件间移动，离组无作用', () => {
    const runtime = new PageRuntime(PASSING_CONFIG);
    runtime.setFocus('dlg-adv-opt1');
    // 弹窗未打开，先模拟打开路径
    runtime.setFocus('btn-new');
    runtime.executeAction('Enter');
    runtime.setFocus('dlg-new-settings');
    runtime.executeAction('Enter');
    runtime.setFocus('dlg-set-advanced');
    runtime.executeAction('Enter');

    runtime.setFocus('dlg-adv-opt1');
    const down = runtime.executeAction('ArrowDown');
    expect(down.after.focusControlId).toBe('dlg-adv-opt2');
    expect(down.outcome).toBe('ok');

    const overflow = runtime.executeAction('ArrowDown');
    expect(overflow.outcome).toBe('no-effect');
    expect(overflow.after.focusControlId).toBe('dlg-adv-opt2');
  });
});

describe('PageRuntime · 嵌套弹窗退出顺序（重点用例）', () => {
  it('打开三层弹窗后逐级 Escape，焦点按触发链归还', () => {
    const runtime = new PageRuntime(PASSING_CONFIG);
    runtime.setFocus('btn-new');
    runtime.executeAction('Enter');
    expect(runtime.getOpenDialogs()).toEqual(['dlg-new']);
    expect(runtime.getFocusId()).toBe('dlg-new-title');

    runtime.setFocus('dlg-new-settings');
    runtime.executeAction('Enter');
    runtime.setFocus('dlg-set-advanced');
    runtime.executeAction('Enter');
    expect(runtime.getOpenDialogs()).toEqual(['dlg-new', 'dlg-settings', 'dlg-advanced']);

    // 第一级 Escape：三级 → 二级，焦点回“高级设置”
    let frame = runtime.executeAction('Escape');
    expect(runtime.getOpenDialogs()).toEqual(['dlg-new', 'dlg-settings']);
    expect(frame.after.focusControlId).toBe('dlg-set-advanced');
    expect(frame.outcome).toBe('region-moved');

    // 第二级 Escape：二级 → 一级，焦点回“更多设置”
    frame = runtime.executeAction('Escape');
    expect(runtime.getOpenDialogs()).toEqual(['dlg-new']);
    expect(frame.after.focusControlId).toBe('dlg-new-settings');

    // 第三级 Escape：一级关闭，焦点回顶栏触发者
    frame = runtime.executeAction('Escape');
    expect(runtime.getOpenDialogs()).toEqual([]);
    expect(frame.after.focusControlId).toBe('btn-new');
    expect(frame.after.regionId).toBe('r-header');
  });

  it('按钮关闭与 Escape 走同一条焦点归还规则', () => {
    const runtime = new PageRuntime(PASSING_CONFIG);
    runtime.setFocus('btn-new');
    runtime.executeAction('Enter');
    runtime.setFocus('dlg-new-settings');
    runtime.executeAction('Enter');
    runtime.setFocus('dlg-set-ok');
    const frame = runtime.executeAction('Enter');
    expect(runtime.getOpenDialogs()).toEqual(['dlg-new']);
    expect(frame.after.focusControlId).toBe('dlg-new-settings');
  });

  it('无弹窗时 Escape 无作用', () => {
    const runtime = new PageRuntime(PASSING_CONFIG);
    runtime.setFocus('search-box');
    const frame = runtime.executeAction('Escape');
    expect(frame.outcome).toBe('no-effect');
    expect(frame.after.focusControlId).toBe('search-box');
  });
});

describe('PageRuntime · 控件动态移除与隐藏', () => {
  it('隐藏控件后 Tab 跳过并记录 hidden-skipped', () => {
    const runtime = new PageRuntime(PASSING_CONFIG);
    runtime.setFocus('btn-hide');
    runtime.executeAction('Enter');
    expect(runtime.getHiddenIds()).toContain('task-3-link');

    runtime.setFocus('task-1-delete');
    runtime.executeAction('Tab'); // 先到 task-2-link
    runtime.executeAction('Tab'); // 再到 task-2-delete
    const frame = runtime.executeAction('Tab'); // 第三跳：第三行整行隐藏，跳过隐藏控件进入侧栏
    expect(frame.outcome).toBe('hidden-skipped');
    expect(frame.skippedControlIds).toEqual(
      expect.arrayContaining(['task-3-link', 'task-3-delete']),
    );
    expect(frame.after.focusControlId).toBe('filter-all');
    expect(frame.after.regionId).toBe('r-side');
  });

  it('确认删除后触发控件消失，焦点按规则落到后续可聚焦控件并给出替代位置说明', () => {
    const runtime = new PageRuntime(PASSING_CONFIG);
    runtime.setFocus('task-2-delete');
    runtime.executeAction('Enter'); // 打开确认弹窗
    expect(runtime.getOpenDialogs()).toEqual(['dlg-confirm']);

    runtime.setFocus('dlg-confirm-ok');
    const frame = runtime.executeAction('Enter');
    expect(runtime.getRemovedIds()).toEqual(
      expect.arrayContaining(['task-2-link', 'task-2-delete']),
    );
    expect(runtime.getOpenDialogs()).toEqual([]);
    // 从弹窗分区回到主列表分区，分类为 region-moved，同时附带替代位置规则说明
    expect(frame.outcome).toBe('region-moved');
    expect(frame.after.focusControlId).toBe('task-3-link');
    expect(frame.fallbackNote).toContain('task-2-delete');
    expect(frame.fallbackNote).toContain('任务三');
  });

  it('被移除控件不可达，setFocus 返回 false', () => {
    const runtime = new PageRuntime(PASSING_CONFIG);
    runtime.setFocus('task-2-delete');
    runtime.executeAction('Enter');
    runtime.setFocus('dlg-confirm-ok');
    runtime.executeAction('Enter');
    expect(runtime.isControlAvailableById('task-2-delete')).toBe(false);
    expect(runtime.setFocus('task-2-delete')).toBe(false);
  });
});

describe('PageRuntime · 焦点丢失缺陷配置', () => {
  it('FLAWED 配置关闭新建弹窗后焦点落到 body，判定 focus-lost', () => {
    const runtime = new PageRuntime(FLAWED_CONFIG);
    runtime.setFocus('btn-new');
    runtime.executeAction('Enter');
    runtime.setFocus('dlg-new-cancel');
    const frame = runtime.executeAction('Enter');
    expect(frame.outcome).toBe('focus-lost');
    expect(frame.after.focusControlId).toBeNull();
    expect(frame.fallbackNote).toContain('焦点丢失');
  });

  it('FLAWED 配置删除行后焦点同样丢失', () => {
    const runtime = new PageRuntime(FLAWED_CONFIG);
    runtime.setFocus('task-2-delete');
    runtime.executeAction('Enter');
    runtime.setFocus('dlg-confirm-ok');
    const frame = runtime.executeAction('Enter');
    expect(frame.outcome).toBe('focus-lost');
    expect(frame.after.focusControlId).toBeNull();
  });

  it('模态弹窗打开期间底层分区不可达、弹窗分区可用', () => {
    const runtime = new PageRuntime(PASSING_CONFIG);
    runtime.setFocus('btn-new');
    runtime.executeAction('Enter');
    const regions = runtime.availableRegions().map((r) => r.id);
    expect(regions).toEqual(['r-dlg-new']);
    expect(runtime.isControlAvailableById('btn-new')).toBe(false);
    expect(runtime.isControlAvailableById('dlg-new-title')).toBe(true);
  });
});
