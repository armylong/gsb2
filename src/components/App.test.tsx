// @vitest-environment jsdom
import { describe, expect, it, beforeEach } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { StoreProvider } from '../store/StoreContext';
import { App } from './App';
import { SEED_STATE } from '../core/seed';

function renderApp() {
  return render(
    <StoreProvider>
      <App />
    </StoreProvider>
  );
}

function clickChip(title: string) {
  const strip = document.querySelector('.event-strip')! as HTMLElement;
  const chip = within(strip).getByText(title).closest('button')!;
  fireEvent.click(chip);
}

beforeEach(() => {
  localStorage.clear();
  cleanup();
});

describe('应用集成冒烟', () => {
  it('挂载后渲染标题、时间线条与全部事件芯片', () => {
    renderApp();
    expect(screen.getByText('口述史年表')).toBeTruthy();
    // 有锚点事件渲染成时间线条
    expect(document.querySelectorAll('.bar').length).toBeGreaterThan(0);
    // 演示数据的 8 个事件都有芯片入口
    for (const e of SEED_STATE.events) {
      expect(screen.getAllByText(e.title).length).toBeGreaterThan(0);
    }
  });

  it('年份无考的码头三事件出现在"无考"专区且带矛盾样式', () => {
    renderApp();
    const lane = document.querySelector('.undated-cards')! as HTMLElement;
    const cards = within(lane);
    expect(cards.getByText('码头行会拜码头')).toBeTruthy();
    expect(cards.getByText('码头公所开张')).toBeTruthy();
    expect(cards.getByText('码头火并')).toBeTruthy();
    expect(lane.querySelectorAll('.undated-card.conflict').length).toBe(3);
  });

  it('关系面板展示循环矛盾链', () => {
    renderApp();
    expect(screen.getByText(/检测到 1 组循环矛盾/)).toBeTruthy();
    expect(screen.getAllByText('回到起点').length).toBeGreaterThan(0);
  });

  it('点击事件芯片打开详情，显示原始记载与允许范围两套表述', () => {
    renderApp();
    clickChip('收到周明远回信');
    expect(screen.getByText('时间信息（保留原始精度）')).toBeTruthy();
    expect(screen.getByText('原始记载')).toBeTruthy();
    expect(screen.getByText('允许范围')).toBeTruthy();
    // 仅知先后事件被关系收紧的提示
    expect(screen.getByText(/范围已被/)).toBeTruthy();
  });

  it('月份视图切换后仍渲染，且条上带精度标注（年/月精度不钉成一天）', () => {
    renderApp();
    fireEvent.click(screen.getByText('月份'));
    const label = document.querySelector('.domain-label')!;
    expect(label.textContent).toContain('月份视图');
    expect(document.querySelectorAll('.bar').length).toBeGreaterThan(0);
    expect(document.querySelectorAll('.precision-tag').length).toBeGreaterThan(0);
  });

  it('选中事件写入 localStorage，导出读回可保留', () => {
    renderApp();
    clickChip('纱厂停工风潮');
    fireEvent.click(screen.getByText('☐ 选中（随导出保留）'));
    const saved = JSON.parse(localStorage.getItem('oral-chronicle:v1')!);
    expect(saved.selectedIds).toContain('e_strike');
  });

  it('事件详情里可跳到对应资料并打开资料编辑器', () => {
    renderApp();
    clickChip('纱厂停工风潮');
    // 风潮有书信、档案两份资料，定位到档案卡片的跳转按钮
    const archiveCard = screen
      .getAllByText('打开资料 ↗')
      .map((b) => b.closest('.cite-card') as HTMLElement)
      .find((card) => card.textContent!.includes('南城纱厂档案摘录'))!;
    fireEvent.click(within(archiveCard).getByText('打开资料 ↗'));
    const modal = document.querySelector('.modal')!;
    expect(modal).toBeTruthy();
    expect(modal.textContent).toContain('南城纱厂档案摘录');
  });

  it('不相容的新关系被阻止并弹出事件链对话框，可撤回', () => {
    renderApp();
    const selects = document.querySelectorAll('.relation-input select');
    fireEvent.change(selects[0], { target: { value: 'e_guild' } });
    fireEvent.change(selects[1], { target: { value: 'e_worship' } });
    fireEvent.click(screen.getByText('保存关系'));
    expect(screen.getByText(/该关系与已有关系不相容/)).toBeTruthy();
    // 对话框给出撤回入口
    expect(screen.getByText('撤回这次编辑')).toBeTruthy();
    fireEvent.click(screen.getByText('撤回这次编辑'));
    // 关系总数未增加
    expect(screen.getByText(/全部关系（7）/)).toBeTruthy();
  });
});
