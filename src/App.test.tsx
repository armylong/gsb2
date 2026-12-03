import { fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import App from './App';
import { STORAGE_KEY } from './storage';

function seedFresh() {
  localStorage.clear();
}

describe('App 主链路', () => {
  beforeEach(seedFresh);

  it('编辑三段、看到窄边放不下提示、存为命名校样', () => {
    render(<App />);

    const titleBox = screen.getByLabelText('标题文字');
    fireEvent.change(titleBox, { target: { value: '荣誉\n纪念章' } });
    expect(screen.getByText(/有未保存编辑/)).toBeTruthy();

    // 切到窄边，输入超窄边外圈上限（18）的文字
    fireEvent.click(screen.getByRole('button', { name: '窄边' }));
    const ringBox = screen.getByLabelText('外圈文字');
    fireEvent.change(ringBox, {
      target: { value: '二〇二六年度先进集体暨劳动模范表彰活动纪念章超长版' },
    });
    expect(screen.getByText(/红色标记处为当前版式放不下/)).toBeTruthy();

    // 命名并保存
    fireEvent.change(screen.getByLabelText('校样版本名'), { target: { value: '送审一稿' } });
    fireEvent.click(screen.getByRole('button', { name: '存为命名校样' }));
    expect(screen.getByText('送审一稿')).toBeTruthy();
    expect(screen.getByText('当前保存点')).toBeTruthy();

    const persisted = JSON.parse(localStorage.getItem(STORAGE_KEY)!);
    expect(persisted.versions).toHaveLength(3); // 两个内置样例 + 新建
    expect(persisted.closedWithUnsaved).toBe(false);
  });

  it('关闭时有未保存编辑，重开并排显示恢复对话框', () => {
    const first = render(<App />);
    fireEvent.change(first.getByLabelText('标题文字'), { target: { value: '未保存的新标题' } });
    first.unmount();

    render(<App />);
    expect(screen.getByRole('dialog', { name: '未保存编辑恢复' })).toBeTruthy();
    expect(screen.getByText('未保存草稿')).toBeTruthy();
    // 选择保留草稿
    fireEvent.click(screen.getByRole('button', { name: /保留未保存草稿/ }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect((screen.getByLabelText('标题文字') as HTMLTextAreaElement).value).toBe('未保存的新标题');
  });

  it('从无署名旧版整面捡回时，缺段后果必须显式确认', () => {
    render(<App />);
    fireEvent.change(screen.getByLabelText('署名文字'), { target: { value: '当前署名内容' } });

    // 打开内置“无署名旧版样例”的捡回对话框
    const restoreBtn = screen.getAllByRole('button', { name: '捡回单段/整面' });
    // 版本卡按更新时间倒序，无署名样例较新，排在第一张
    fireEvent.click(restoreBtn[0]);

    const dialog = screen.getByRole('dialog');
    fireEvent.click(within(dialog).getByText('整面捡回'));
    // 出现缺段警告（role=alert），且确认按钮禁用
    expect(within(dialog).getByRole('alert').textContent).toContain('是空的');
    const confirmBtn = within(dialog).getByRole('button', { name: '确认捡回' });
    expect(confirmBtn.hasAttribute('disabled')).toBe(true);
    // 勾选知情确认后可提交
    fireEvent.click(within(dialog).getByText(/我已了解/));
    expect(confirmBtn.hasAttribute('disabled')).toBe(false);
  });
});
