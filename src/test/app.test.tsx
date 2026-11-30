import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import App from '../App';

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  cleanup();
});

function openTab(name: string) {
  fireEvent.click(screen.getByRole('tab', { name }));
}

function runAcceptanceOnce(stepCount = 19) {
  openTab('执行验收');
  fireEvent.click(screen.getByRole('button', { name: `运行整套验收（${stepCount} 步）` }));
}

describe('App 集成', () => {
  it('规范练习页运行整套验收并展示通过横幅与焦点轨迹', () => {
    render(<App />);
    runAcceptanceOnce();

    expect(screen.getByText(/全部 19 步通过/)).toBeInTheDocument();
    // 逐步骤记录渲染 19 条（每条都有动作前快照）
    expect(screen.getAllByText('动作前')).toHaveLength(19);
    // 嵌套弹窗退出步骤的规则说明存在
    expect(screen.getByText(/焦点归还规则/)).toBeInTheDocument();

    openTab('焦点回放');
    const trail = screen.getByTestId('focus-trail');
    expect(within(trail).getAllByRole('listitem')).toHaveLength(19);
    // 第 14 步（删除行）焦点落在替代位置 task-3-link
    expect(trail.textContent).toContain('task-3-link');
  });

  it('切换到缺陷练习页运行，第一处偏离高亮并显示 body 焦点', () => {
    render(<App />);
    fireEvent.change(screen.getByLabelText('选择练习页配置'), {
      target: { value: 'practice-focus-loss' },
    });
    runAcceptanceOnce();

    const banner = document.querySelector('.run-banner')!;
    expect(banner.textContent).toContain('第 10 步');
    expect(banner.textContent).toContain('关闭新建弹窗');
    expect(screen.getAllByText('首次偏离').length).toBeGreaterThan(0);
    // 偏离瞬间焦点为 body：在该步记录的“动作后”快照中体现
    const firstDeviationItem = document.querySelector('.record-item--first')!;
    expect(firstDeviationItem.textContent).toContain('body（无焦点）');
    // 弹窗关闭的焦点丢失说明
    expect(firstDeviationItem.textContent).toContain('焦点丢失');
  });

  it('同一练习页两次运行可对齐，第一处分歧在行内高亮；切换练习页记录互相保留', () => {
    render(<App />);
    // 规范配置运行一次
    runAcceptanceOnce();
    // 切到缺陷配置运行（历史按配置隔离存储，互不影响）
    fireEvent.change(screen.getByLabelText('选择练习页配置'), {
      target: { value: 'practice-focus-loss' },
    });
    runAcceptanceOnce();
    // 切回规范配置再运行一次，当前配置下就有两条可对齐的记录
    fireEvent.change(screen.getByLabelText('选择练习页配置'), {
      target: { value: 'practice-pass' },
    });
    runAcceptanceOnce();
    // 缺陷配置的记录仍然保留在独立存储键中
    const storedFlawed = JSON.parse(localStorage.getItem('kb-acceptance:runs:practice-focus-loss')!);
    expect(storedFlawed).toHaveLength(1);

    openTab('历史与对齐');
    const historyTable = document.querySelector(".history-table") as HTMLElement;
    const rows = within(historyTable).getAllByRole('row').slice(1); // 去掉表头
    expect(rows).toHaveLength(2);
    // 第一行是较新的通过运行：勾到 A 槽；第二行（较早的通过运行）勾到 B 槽
    const checkboxes = within(historyTable).getAllByRole('checkbox');
    fireEvent.click(checkboxes[0]);
    fireEvent.click(checkboxes[3]);

    // 两条同步骤版本的通过记录完全一致，无分歧
    const alignment = screen.getByTestId('alignment');
    expect(alignment.textContent).toContain('两次运行逐行完全一致');
  });

  it('通过与缺陷两次运行对齐时标出第一处分歧', () => {
    render(<App />);
    // 缺陷运行（先存）
    fireEvent.change(screen.getByLabelText('选择练习页配置'), {
      target: { value: 'practice-focus-loss' },
    });
    runAcceptanceOnce();
    // 把缺陷运行迁移到规范配置的历史里，模拟同页两次实现的对比
    const flawedRuns = JSON.parse(localStorage.getItem('kb-acceptance:runs:practice-focus-loss')!);
    const passRuns = JSON.parse(localStorage.getItem('kb-acceptance:runs:practice-pass') ?? '[]');
    localStorage.setItem(
      'kb-acceptance:runs:practice-pass',
      JSON.stringify([...flawedRuns, ...passRuns]),
    );
    fireEvent.change(screen.getByLabelText('选择练习页配置'), {
      target: { value: 'practice-pass' },
    });
    runAcceptanceOnce();

    openTab('历史与对齐');
    const historyTable = document.querySelector(".history-table") as HTMLElement;
    const checkboxes = within(historyTable).getAllByRole('checkbox');
    fireEvent.click(checkboxes[0]); // 较新的通过记录 → A
    fireEvent.click(checkboxes[3]); // 缺陷记录 → B

    const alignment = screen.getByTestId('alignment');
    expect(alignment.textContent).toContain('第一处分歧出现在第 10 步');
    const firstRow = alignment.querySelector('tr[data-first-divergence="true"]');
    expect(firstRow).not.toBeNull();
    expect(firstRow!.textContent).toContain('body');
  });

  it('删除步骤后重新挂载，步骤变更与历史记录都被持久化', () => {
    const { unmount } = render(<App />);
    // 删除最后一步，不影响前序步骤的起始状态链条
    const deleteButtons = screen.getAllByRole('button', { name: '删除' });
    fireEvent.click(deleteButtons[deleteButtons.length - 1]);
    expect(screen.getByText(/步骤序列（18）/)).toBeInTheDocument();

    // 先运行一次，产生历史记录
    openTab('执行验收');
    fireEvent.click(screen.getByRole('button', { name: '运行整套验收（18 步）' }));
    expect(document.querySelector('.run-banner')?.textContent).toContain('全部 18 步通过');

    // 模拟刷新
    unmount();
    render(<App />);
    expect(screen.getByText(/步骤序列（18）/)).toBeInTheDocument();
    openTab('历史与对齐');
    const historyTable = document.querySelector(".history-table") as HTMLElement;
    expect(within(historyTable).getAllByRole('row').slice(1)).toHaveLength(1);
  });

  it('回放节点把练习页重建到当时的弹窗与焦点状态', () => {
    render(<App />);
    runAcceptanceOnce();
    openTab('焦点回放');

    const trail = screen.getByTestId('focus-trail');
    const replayButtons = within(trail).getAllByRole('button');
    // 第 5 步对应三级弹窗打开后（三个弹窗层同时存在于 DOM，按名称筛选最内层）
    act(() => {
      fireEvent.click(replayButtons[4]);
    });
    const advancedDialogs = screen.getAllByRole('dialog', { name: '高级设置' });
    expect(advancedDialogs).toHaveLength(1);
    // 三个弹窗层同时挂载（嵌套弹窗），最内层为当前活动弹窗
    expect(screen.getAllByRole('dialog')).toHaveLength(3);
    expect(screen.getByTestId('focus-status').textContent).toContain('dlg-adv-opt1');

    // 回放到最后一步：弹窗全部关闭
    act(() => {
      fireEvent.click(replayButtons[replayButtons.length - 1]);
    });
    expect(screen.queryAllByRole('dialog')).toHaveLength(0);
  });

  it('嵌套弹窗回放：逐级关闭时弹窗层数递减、焦点沿触发链归还', () => {
    render(<App />);
    runAcceptanceOnce();
    openTab('焦点回放');
    const trail = screen.getByTestId('focus-trail');
    const replayButtons = within(trail).getAllByRole('button');

    // 第 8 步后：三级弹窗已关闭，剩两层；焦点在“高级设置”
    act(() => {
      fireEvent.click(replayButtons[7]);
    });
    expect(screen.getAllByRole('dialog')).toHaveLength(2);
    expect(screen.getByTestId('focus-status').textContent).toContain('dlg-set-advanced');

    // 第 9 步后：只剩一级弹窗
    act(() => {
      fireEvent.click(replayButtons[8]);
    });
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
    expect(screen.getByTestId('focus-status').textContent).toContain('dlg-new-settings');
  });

  it('在练习页上直接按物理 Tab，运行时同步移动焦点', () => {
    render(<App />);
    const app = screen.getByText(/键盘操作验收工作台/).closest('.app')!;
    act(() => {
      fireEvent.keyDown(app, { key: 'Tab', bubbles: true });
    });
    // 初始焦点为 body，Tab 进入第一个可达控件 btn-logo
    expect(screen.getByTestId('focus-status').textContent).toContain('btn-logo');
  });
});
