import { fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import App from './App';
import { STORAGE_KEY, loadState } from './storage';

/** 模拟“另一个标签”写入整份状态后，本标签收到 storage 事件 */
function emitRemoteWrite(remoteVersions: unknown[]) {
  const current = loadState();
  const remote = { ...current, versions: remoteVersions };
  const raw = JSON.stringify(remote);
  // 用 fireEvent 派发，保证 React 在 act 内刷新状态
  fireEvent(window, new StorageEvent('storage', { key: STORAGE_KEY, newValue: raw }));
}

describe('多标签协作', () => {
  beforeEach(() => localStorage.clear());

  it('对端更新命名校样时出现提示，且本标签正在输入的草稿不被覆盖', () => {
    render(<App />);
    // 本标签先打字
    fireEvent.change(screen.getByLabelText('标题文字'), { target: { value: '本标签未保存标题' } });

    // 对端把某份命名校样改名后写回
    const state = loadState();
    const remoteVersions = state.versions.map((v, i) =>
      i === 0 ? { ...v, name: '对端刚改的新名字', updatedAt: v.updatedAt + 5000 } : v,
    );
    emitRemoteWrite(remoteVersions);

    // 出现跨标签横幅
    const banner = screen.getByRole('status');
    expect(banner.textContent).toContain('另一个浏览器标签刚更新了命名校样');
    expect(banner.textContent).toContain('草稿文字已保留');

    // 本标签草稿原样保留
    expect((screen.getByLabelText('标题文字') as HTMLTextAreaElement).value).toBe('本标签未保存标题');

    // 对端的改名进入版本列表（点“加载另一边的校样列表”）
    fireEvent.click(within(banner).getByRole('button', { name: '加载另一边的校样列表' }));
    expect(screen.getAllByText('对端刚改的新名字').length).toBeGreaterThan(0);
  });

  it('选择“先不管”后横幅消失，草稿仍在', () => {
    render(<App />);
    fireEvent.change(screen.getByLabelText('署名文字'), { target: { value: '本地署名' } });

    const state = loadState();
    const remoteVersions = [
      ...state.versions,
      {
        id: 'remote-new',
        name: '对端新建校样',
        createdAt: Date.now(),
        updatedAt: Date.now(),
        proof: state.draft,
      },
    ];
    emitRemoteWrite(remoteVersions);

    const banner = screen.getByRole('status');
    fireEvent.click(within(banner).getByRole('button', { name: /先不管/ }));
    expect(screen.queryByRole('status')).toBeNull();
    expect((screen.getByLabelText('署名文字') as HTMLTextAreaElement).value).toBe('本地署名');
  });
});
