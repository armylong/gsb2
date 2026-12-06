// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import App from './App';

// 组件冒烟测试: 验证 App 能真实挂载, SVG 渲染出孔位/线段, 主要交互不抛运行时异常。
describe('App 冒烟', () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;

  beforeEach(() => {
    localStorage.clear();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  const render = () => act(() => root.render(<App />));

  it('挂载后渲染左右两只脚、孔位和分步骤列表', () => {
    render();
    const plans = container.querySelectorAll('svg.shoe-plan');
    expect(plans.length).toBe(2);
    // 每只脚 6 排 × 2 列 = 12 个孔
    const holes = plans[0].querySelectorAll('.hole-dot');
    expect(holes.length).toBe(12);
    // 至少画出了走线
    expect(plans[0].querySelectorAll('.lace-line, .seg-edited').length).toBeGreaterThan(0);
    // 步骤列表包含起点和若干穿孔步骤
    expect(container.querySelectorAll('.step-row').length).toBeGreaterThan(5);
  });

  it('点击步骤可选中, 回退/前进按钮改变游标且不丢后续步骤', () => {
    render();
    const stepRows = container.querySelectorAll('.step-row');
    act(() => {
      (stepRows[2] as HTMLElement).click();
    });
    expect(container.querySelectorAll('.step-row.selected').length).toBe(1);

    const buttons = [...container.querySelectorAll('button')] as HTMLButtonElement[];
    const back = buttons.find((b) => b.textContent?.includes('回退一步'))!;
    const fwd = buttons.find((b) => b.textContent?.includes('前进一步'))!;
    const totalBefore = container.querySelectorAll('.step-row').length;
    act(() => back.click());
    act(() => back.click());
    act(() => fwd.click());
    // 回退只是暂看, 后续步骤仍在
    expect(container.querySelectorAll('.step-row').length).toBe(totalBefore);
  });

  it('切换到交叉式再切回, 交叉与绕向练习可被识别', () => {
    render();
    const clickButton = (text: string) => {
      const btn = ([...container.querySelectorAll('button')] as HTMLButtonElement[]).find((b) =>
        b.textContent?.includes(text),
      )!;
      act(() => btn.click());
    };
    clickButton('交叉式');
    expect(container.querySelectorAll('.cross-mark').length).toBeGreaterThan(0);

    clickButton('绕错方向练习');
    // 练习例子应出现绕反提示(! 标记或提示 chip)
    const hasWarn =
      container.querySelectorAll('.warn-mark').length > 0 ||
      container.textContent?.includes('绕反') === true ||
      container.textContent?.includes('绕向可疑') === true;
    expect(hasWarn).toBe(true);

    clickButton('直排式');
    expect(container.querySelectorAll('.cross-mark').length).toBe(0);
  });

  it('插入流程: 打开编辑面板、出现影响分析, 取消后回到正常视图', () => {
    render();
    const insertBtn = ([...container.querySelectorAll('button')] as HTMLButtonElement[]).find((b) =>
      b.textContent?.includes('在此前插入'),
    )!;
    act(() => insertBtn.click());
    expect(container.querySelector('.edit-panel h3')?.textContent).toContain('影响预览');
    const cancel = ([...container.querySelectorAll('button')] as HTMLButtonElement[]).find((b) =>
      b.textContent?.includes('放弃'),
    )!;
    act(() => cancel.click());
    expect(container.querySelector('.edit-panel.empty')).toBeTruthy();
  });
});
