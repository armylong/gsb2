import { describe, expect, it } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import App from './App';

function firstColumn(code: string) {
  const columns = screen.getAllByRole('region', { name: /文案编辑/ });
  const column = columns.find((candidate) => candidate.getAttribute('aria-label')?.includes(`（${code}）`));
  if (!column) throw new Error(`找不到 ${code} 编辑列`);
  return column;
}

describe('App', () => {
  it('previews the sample per language with default text for an empty address', async () => {
    const user = userEvent.setup();
    render(<App />);

    const address = screen.getByLabelText('补充地址');
    await user.clear(address);

    const zhRendered = screen.getAllByTestId('rendered-text')[0];
    expect(zhRendered).toHaveTextContent('票务窗口');
    expect(screen.getAllByText('补充地址为空，使用缺省文本').length).toBeGreaterThanOrEqual(1);
    // the ordinary Chinese parentheses are preserved verbatim
    expect(zhRendered.textContent).toContain('（票务窗口）');
  });

  it('switches plural variants when the count changes', async () => {
    const user = userEvent.setup();
    render(<App />);

    const count = screen.getByLabelText('数量');
    await user.clear(count);
    await user.type(count, '1');

    const english = firstColumn('en-US');
    expect(within(english).getByText('one · 单数').closest('.variant-card')).toHaveClass('is-hit');
    expect(within(english).getAllByTestId('rendered-text')[0].textContent).toContain('1 ticket is booked');
  });

  it('audits variants that are not the currently selected page item', async () => {
    const user = userEvent.setup();
    render(<App />);

    await user.click(screen.getByRole('button', { name: /活动提醒/ }));

    const audit = screen.getByRole('region', { name: '全量检查' });
    expect(within(audit).getAllByText(/会被数量命中的 many · 多数 版本不存在/).length).toBeGreaterThan(0);
    expect(within(audit).getAllByText(/本地稿没有使用 \{address\}/).length).toBeGreaterThan(0);
  });

  it('lists affected languages and versions before renaming, and preserves sample input on cancel', async () => {
    const user = userEvent.setup();
    render(<App />);

    await user.click(screen.getByRole('button', { name: /场地变更/ }));
    const russian = firstColumn('ru-RU');
    await user.click(within(russian).getByRole('button', { name: /\{venue\}/ }));

    let dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText('Русский')).toBeInTheDocument();
    expect(within(dialog).getByText('English')).toBeInTheDocument();
    expect(within(dialog).getByText(/共出现在/)).toBeInTheDocument();

    const name = screen.getByLabelText('新替换位名');
    await user.clear(name);
    await user.type(name, 'address');

    dialog = screen.getByRole('dialog');
    expect(within(dialog).getAllByText(/可自动改名/).length).toBeGreaterThan(0);
    expect(within(dialog).getAllByText(/需确认/).length).toBeGreaterThan(0);
    expect(within(dialog).getAllByText(/本版本已含 \{address\}/).length).toBeGreaterThan(0);
    expect(within(dialog).getByRole('button', { name: /还有 1 处待确认/ })).toBeDisabled();

    await user.click(within(dialog).getByRole('button', { name: '放弃修改' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByLabelText('姓名')).toHaveValue('张伟');
  });

  it('applies a grouped rename after confirming the conflict', async () => {
    const user = userEvent.setup();
    render(<App />);

    await user.click(screen.getByRole('button', { name: /场地变更/ }));
    await user.click(within(firstColumn('ru-RU')).getByRole('button', { name: /\{venue\}/ }));
    const name = screen.getByLabelText('新替换位名');
    await user.clear(name);
    await user.type(name, 'address');

    const dialog = screen.getByRole('dialog');
    await user.click(within(dialog).getByRole('checkbox'));
    await user.click(within(dialog).getByRole('button', { name: '应用改名' }));

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    const russian = firstColumn('ru-RU');
    expect(within(russian).queryByText(/未约定/)).not.toBeInTheDocument();
    expect(within(russian).getByText(/изменилось: \(\{address\}\)/)).toBeInTheDocument();
  });

  it('imports another sample, keeps bad fields pending and still previews good ones', async () => {
    const user = userEvent.setup();
    render(<App />);

    await user.click(screen.getByText('导入另一组示例数据'));
    await user.click(screen.getByRole('button', { name: '填入示例：数量边界（含坏字段）' }));
    await user.click(screen.getByRole('button', { name: '导入并检查' }));

    expect(screen.getByLabelText('姓名')).toHaveValue('周洋');
    expect(screen.getByText(/待修正：导入的值没通过检查/)).toBeInTheDocument();
    expect(screen.getByText(/数量需要是整数/)).toBeInTheDocument();
    // preview still runs for the accepted fields
    expect(screen.getAllByTestId('rendered-text')[0].textContent).toContain('周洋');
  });

  it('jumps through checklist steps with their own sample values', async () => {
    const user = userEvent.setup();
    render(<App />);

    await user.click(screen.getAllByRole('button', { name: /跳过去核对（RU）/ })[0]);
    expect(screen.getByLabelText('姓名')).toHaveValue('欧阳娜娜·阿卜杜拉赫曼·冯·霍亨索伦·施密特');
    expect(screen.getByLabelText('数量')).toHaveValue('3');
    expect(screen.getAllByTestId('rendered-text')[0].textContent).toContain('欧阳娜娜');
  });
});
