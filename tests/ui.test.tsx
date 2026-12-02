import { describe, expect, it } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { App } from '../src/App';

function setup() {
  localStorage.clear();
  return { user: userEvent.setup(), ...render(<App />) };
}

describe('界面交互', () => {
  it('渲染行号、列名、批次分组与当前输入', () => {
    setup();
    expect(screen.getByRole('grid')).toBeInTheDocument();
    expect(screen.getAllByRole('columnheader', { name: /行号/ }).length).toBeGreaterThan(0);
    expect(screen.getAllByRole('columnheader', { name: /数量/ }).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/批次 2603-A/).length).toBeGreaterThan(0);
    expect(screen.getByTestId('cell-1-paper')).toHaveTextContent('铜版纸 128g');
    // 选中格有常驻输入框
    const input = document.querySelector('#cell-R-001-paper .cell-input') as HTMLInputElement;
    expect(input).not.toBeNull();
    expect(document.activeElement).toBe(input);
  });

  it('直接键入替换值并按 Enter 下移', async () => {
    const { user } = setup();
    await user.click(screen.getByTestId('cell-1-paper'));
    await user.keyboard('新闻纸 45g');
    await user.keyboard('{Enter}');
    expect(screen.getByTestId('cell-1-paper')).toHaveTextContent('新闻纸 45g');
    expect(screen.getByTestId('cell-2-paper').closest('td')).toHaveClass('selected');
  });

  it('非法数量显示错误并保留原值', async () => {
    const { user } = setup();
    await user.click(screen.getByTestId('cell-1-qty'));
    await user.keyboard('9x');
    await user.keyboard('{Enter}');
    expect(await screen.findByRole('alert')).toHaveTextContent('不是整数');
    expect(screen.getByTestId('cell-1-qty')).toHaveTextContent('4,800');
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('Tab 跨行移动到下一个可录入格', async () => {
    const { user } = setup();
    await user.click(screen.getByTestId('cell-1-qty'));
    await user.keyboard('{Tab}');
    expect(screen.getByTestId('cell-1-remark').closest('td')).toHaveClass('selected');
    await user.keyboard('{Tab}');
    expect(screen.getByTestId('cell-2-paper').closest('td')).toHaveClass('selected');
  });

  it('粘贴面板预览不匹配行，确认前原值不变，应用后可撤销', async () => {
    const { user } = setup();
    await user.click(screen.getByTestId('cell-1-paper'));
    await user.click(screen.getByRole('button', { name: '粘贴数据' }));
    const dialog = await screen.findByRole('dialog');
    const area = within(dialog).getByLabelText(/粘贴区/);
    await user.click(area);
    await user.paste('纸张\t数量\n胶版纸 80g\t7000\n铜版纸 128g\tabc');
    expect(within(dialog).getByText(/有效 1/)).toBeInTheDocument();
    expect(within(dialog).getByText(/不匹配的行不会被写入/)).toBeInTheDocument();
    // 确认前原值不变
    expect(screen.getByTestId('cell-1-paper')).toHaveTextContent('铜版纸 128g');
    await user.click(within(dialog).getByRole('button', { name: /应用 1 行有效数据/ }));
    expect(screen.getByTestId('cell-1-paper')).toHaveTextContent('胶版纸 80g');
    expect(screen.getByTestId('cell-1-qty')).toHaveTextContent('7,000');
    await user.keyboard('{Control>}z{/Control}');
    expect(screen.getByTestId('cell-1-paper')).toHaveTextContent('铜版纸 128g');
    expect(screen.getByTestId('cell-1-qty')).toHaveTextContent('4,800');
  });

  it('返回修正回到粘贴区，面板不关闭也不改数据', async () => {
    const { user } = setup();
    await user.click(screen.getByTestId('cell-1-paper'));
    await user.click(screen.getByRole('button', { name: '粘贴数据' }));
    const dialog = await screen.findByRole('dialog');
    const area = within(dialog).getByLabelText(/粘贴区/) as HTMLTextAreaElement;
    await user.click(area);
    await user.paste('纸张\n新闻纸 45g');
    await user.click(within(dialog).getByRole('button', { name: '返回修正' }));
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(document.activeElement).toBe(area);
    expect(screen.getByTestId('cell-1-paper')).toHaveTextContent('铜版纸 128g');
  });

  it('登记更正后合计同时计入原数量与差额，负数给出来源', async () => {
    const { user } = setup();
    await user.click(screen.getByTestId('cell-1-paper'));
    await user.click(screen.getByRole('button', { name: '登记更正' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByPlaceholderText(/主任口头通知/), '补退单 BT-9');
    const deltaInput = within(dialog).getByPlaceholderText(/可正可负/);
    await user.clear(deltaInput);
    await user.type(deltaInput, '-60000');
    await user.click(within(dialog).getByRole('button', { name: '登记更正' }));
    expect(await screen.findByText(/合计 -800 为负数/)).toBeInTheDocument();
    expect(screen.getByText(/当前输入：差额 = -60000/)).toBeInTheDocument();
    expect(screen.getAllByText(/483,400/).length).toBeGreaterThan(0);
  });

  it('排序后选中仍指向同一行，撤销恢复原视图', async () => {
    const { user } = setup();
    await user.click(screen.getByTestId('cell-3-qty'));
    const selectedId = document.querySelector('.selected-row')?.id;
    const sortSelect = screen.getByLabelText('排序');
    await user.selectOptions(sortSelect, 'qtyDesc');
    expect(document.querySelector('.selected-row')?.id).toBe(selectedId);
    await user.keyboard('{Control>}z{/Control}');
    expect((screen.getByLabelText('排序') as HTMLSelectElement).value).toBe('sheet');
    expect(document.querySelector('.selected-row')?.id).toBe(selectedId);
  });
});
