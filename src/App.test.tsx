import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// jsdom 无真实排版，用可变桩控制每个预览的溢出结果。
// 用默认设置里的面板高度识别是哪一个预览，避免依赖 hook 调用次序。
const mock = vi.hoisted(() => ({
  heightToKind: {
    300: 'landscape',
    520: 'portrait',
    380: 'phone',
  } as Record<number, string>,
  overflow: {
    landscape: { panel: false, paras: [] as string[] },
    portrait: { panel: false, paras: [] as string[] },
    phone: { panel: false, paras: [] as string[] },
  } as Record<string, { panel: boolean; paras: string[] }>,
}));

vi.mock('./hooks/useOverflow', () => ({
  useOverflow: (args: {
    size: { height: number };
    paragraphIds: string[];
  }) => {
    const kind = mock.heightToKind[args.size.height] ?? 'landscape';
    const cur = mock.overflow[kind];
    const paragraphs: Record<string, boolean> = {};
    for (const id of args.paragraphIds) {
      paragraphs[id] = cur.paras.includes(id);
    }
    return {
      result: {
        panelOverflowed: cur.panel,
        overflowBy: cur.panel ? 37 : 0,
        paragraphs,
      },
      scrollRef: { current: null },
      innerRef: { current: null },
      registerPara: () => () => undefined,
    };
  },
}));

import { App } from './App.tsx';

const STORAGE_KEY = 'bilingual-label-editor:draft:v1';

beforeEach(() => {
  localStorage.clear();
  // 原地重置，保持 mock 工厂闭包持有的对象引用不变
  for (const kind of ['landscape', 'portrait', 'phone'] as const) {
    mock.overflow[kind] = { panel: false, paras: [] };
  }
});

describe('App 集成：小样与核对', () => {
  it('加载小样即显示缺段与顺序错位问题，并渲染 RTL 方向', () => {
    render(<App />);
    const messages = screen
      .getAllByTestId(/^issue-/)
      .map((el) => el.textContent)
      .join('');
    expect(messages).toContain('顺序错位');
    expect(messages).toContain('缺');
    const arTextarea = screen.getByTestId('textarea-ar-grp-1');
    expect(arTextarea.closest('[dir="rtl"]')).not.toBeNull();
  });

  it('三种预览同时渲染，标记 token 带对应样式类', () => {
    render(<App />);
    for (const kind of ['landscape', 'portrait', 'phone'] as const) {
      expect(screen.getByTestId(`panel-${kind}`)).toBeInTheDocument();
    }
    const phone = screen.getByTestId('panel-phone');
    expect(phone.querySelectorAll('.token-nowrap').length).toBeGreaterThan(0);
    expect(phone.querySelectorAll('.token-breakword').length).toBeGreaterThan(0);
  });

  it('溢出时显示提示，点击后聚焦对应 textarea 并全选完整编辑文本', async () => {
    const user = userEvent.setup();
    render(<App />);
    mock.overflow.phone = { panel: true, paras: ['zh:grp-2', 'ar:grp-2'] };
    // 切换选中组以触发重渲染（grp-1 初始即选中，再点不会产生状态变化）
    await user.click(screen.getByTestId('select-grp-3'));

    const badge = screen.getByTestId('overflow-badge-phone');
    expect(badge).toBeEnabled();
    expect(badge.textContent).toContain('超出预算');

    await user.click(badge);
    const ta = screen.getByTestId(
      'textarea-zh-grp-2',
    ) as HTMLTextAreaElement;
    await vi.waitFor(() => expect(ta).toHaveFocus());
    expect(ta.selectionStart).toBe(0);
    expect(ta.selectionEnd).toBe(ta.value.length);
  });

  it('段落级溢出按钮也能跳回编辑器', async () => {
    const user = userEvent.setup();
    render(<App />);
    mock.overflow.portrait = { panel: true, paras: ['ar:grp-1'] };
    await user.click(screen.getByTestId('select-grp-3'));

    const jumpBtn = within(screen.getByTestId('panel-portrait')).getByRole(
      'button',
      { name: /回到编辑/ },
    );
    await user.click(jumpBtn);
    await vi.waitFor(() =>
      expect(screen.getByTestId('textarea-ar-grp-1')).toHaveFocus(),
    );
  });

  it('修改预览尺寸后，当前选中段落保持不变', async () => {
    const user = userEvent.setup();
    render(<App />);
    await user.click(screen.getByTestId('select-grp-2'));
    const widthInput = screen.getByLabelText('手机宽度') as HTMLInputElement;
    await user.clear(widthInput);
    await user.type(widthInput, '260');
    expect(screen.getByTestId('group-grp-2')).toHaveClass('group-selected');
    expect(
      screen
        .getByTestId('panel-phone')
        .querySelectorAll('.para-selected').length,
    ).toBeGreaterThan(0);
  });

  it('Alt+ArrowDown 成组移动段落，脚注编号按新顺序重排', async () => {
    const user = userEvent.setup();
    render(<App />);
    // 返回 { 段落id: 该段正文里的脚注号 }，验证“定义不动、编号按新顺序重排”
    const zhNumbering = (): Record<string, string> => {
      const out: Record<string, string> = {};
      const paras = screen
        .getByTestId('panel-phone')
        .querySelectorAll('.label-lang[data-key="zh"] .label-para');
      paras.forEach((p) => {
        const ref = p.querySelector('.fnref:not(.fnref-bad)');
        if (ref) out[p.getAttribute('data-paragraph-id')!] = ref.textContent!;
      });
      return out;
    };
    expect(zhNumbering()).toEqual({
      'grp-1': '1',
      'grp-2': '2',
      'grp-4': '3',
    });

    await user.click(screen.getByTestId('select-grp-1'));
    await user.click(screen.getByTestId('textarea-zh-grp-1'));
    fireEvent.keyDown(screen.getByTestId('textarea-zh-grp-1'), {
      key: 'ArrowDown',
      altKey: true,
      bubbles: true,
    });

    // grp-1 下移到 grp-2 之后：fn-a2 变成 1，fn-a1 变成 2，fn-a4 仍是 3
    expect(zhNumbering()).toEqual({
      'grp-2': '1',
      'grp-1': '2',
      'grp-4': '3',
    });
  });

  it('编辑内容自动写入 localStorage，重新挂载后恢复', async () => {
    const user = userEvent.setup();
    const { unmount } = render(<App />);
    const ta = screen.getByTestId('textarea-zh-grp-1');
    await user.clear(ta);
    await user.type(ta, '刷新后仍在的修改');
    await vi.waitFor(() => {
      expect(localStorage.getItem(STORAGE_KEY)).toContain('刷新后仍在的修改');
    });
    unmount();

    render(<App />);
    expect(screen.getByTestId('textarea-zh-grp-1')).toHaveValue(
      '刷新后仍在的修改',
    );
  });

  it('问题清单可跳转，对齐按钮消除错位与缺段', async () => {
    const user = userEvent.setup();
    render(<App />);
    const jumpButtons = screen
      .getAllByRole('button', { name: '跳到段落' })
      .filter((b) => b.closest('[data-testid^="issue-"]'));
    expect(jumpButtons.length).toBeGreaterThan(0);
    await user.click(jumpButtons[0]);
    await vi.waitFor(() => {
      expect(document.activeElement?.tagName).toBe('TEXTAREA');
    });

    await user.click(screen.getByRole('button', { name: /以中文顺序对齐/ }));
    const kinds = screen
      .getAllByTestId(/^issue-/)
      .map((el) => el.querySelector('.issue-kind')?.textContent);
    // 结构问题消除；补建的空段仍会提示“空段”
    expect(kinds).not.toContain('顺序错位');
    expect(kinds).not.toContain('缺段');
    expect(kinds).not.toContain('单边段落');
  });

  it('补建空段：缺失语言出现可编辑 textarea', async () => {
    const user = userEvent.setup();
    render(<App />);
    expect(screen.queryByTestId('textarea-ar-grp-3')).toBeNull();
    await user.click(screen.getByTestId('create-missing-ar-grp-3'));
    expect(await screen.findByTestId('textarea-ar-grp-3')).toBeInTheDocument();
  });
});
