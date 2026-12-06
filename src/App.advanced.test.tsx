// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import App from './App';

const byText = (container: HTMLElement, text: string) =>
  ([...container.querySelectorAll('button')] as HTMLButtonElement[]).find((b) =>
    b.textContent?.includes(text),
  )!;

describe('高级交互(对应需求 2/3/4/6)', () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;

  beforeEach(() => {
    localStorage.clear();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => root.render(<App />));
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  const click = (el: Element) =>
    act(() => el.dispatchEvent(new MouseEvent('click', { bubbles: true })));

  // React 受控 input 需要走原生 value setter 才能触发 onChange
  const setInput = (el: HTMLInputElement, value: string) => {
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!;
    act(() => {
      setter.call(el, value);
      el.dispatchEvent(new Event('input', { bubbles: true }));
    });
  };

  it('提起一根线端: 高亮它经过的孔, 再次点击放下', () => {
    click(byText(container, '交叉式'));
    const plans = container.querySelectorAll('svg.shoe-plan');
    const tag = plans[0].querySelectorAll('.end-tag')[0];
    expect(plans[0].querySelectorAll('.hole-lift-ring').length).toBe(0);
    click(tag);
    const rings = plans[0].querySelectorAll('.hole-lift-ring');
    expect(rings.length).toBeGreaterThan(1);
    // 另一只脚同步高亮(同一份穿法)
    expect(container.querySelectorAll('svg.shoe-plan')[1].querySelectorAll('.hole-lift-ring').length).toBe(rings.length);
    // 放下
    click(tag);
    expect(plans[0].querySelectorAll('.hole-lift-ring').length).toBe(0);
  });

  it('点击交叉点可以调换谁压在上面', () => {
    click(byText(container, '交叉式'));
    const marks = container.querySelectorAll('svg.shoe-plan')[0].querySelectorAll('.cross-mark');
    expect(marks.length).toBeGreaterThan(0);
    const titleBefore = marks[0].querySelector('title')?.textContent ?? '';
    const overBefore = titleBefore.match(/当前 ([AB]) 端压在上方/)?.[1];
    click(marks[0]);
    const titleAfter = container
      .querySelectorAll('svg.shoe-plan')[0]
      .querySelectorAll('.cross-mark')[0]
      .querySelector('title')?.textContent ?? '';
    const overAfter = titleAfter.match(/当前 ([AB]) 端压在上方/)?.[1];
    expect(overAfter).toBeTruthy();
    expect(overAfter).not.toBe(overBefore);
  });

  it('左右脚镜像: 交叉数与孔数一致, 线端标签在两图中左右位置相反', () => {
    click(byText(container, '交叉式'));
    const plans = container.querySelectorAll('svg.shoe-plan');
    expect(plans[0].querySelectorAll('.hole-dot').length).toBe(12);
    expect(plans[1].querySelectorAll('.hole-dot').length).toBe(12);
    expect(plans[0].querySelectorAll('.cross-mark').length).toBe(plans[1].querySelectorAll('.cross-mark').length);
    // A 端标签: 右脚在左孔(screen 0), 左脚镜像应在右
    const tagX = (plan: Element, end: string) => {
      const g = [...plan.querySelectorAll('.end-tag')].find((el) =>
        el.querySelector('text')?.textContent?.startsWith(end),
      )!;
      const rect = g.querySelector('rect')!;
      return Number(rect.getAttribute('x'));
    };
    // 两只脚的 A 标签 x 坐标应不同(镜像对调)
    const aR = tagX(plans[0], 'A');
    const aL = tagX(plans[1], 'A');
    expect(aR).not.toBe(aL);
  });

  it('移除穿孔: 影响预览列出交叉, 全部确认后才能提交, 提交后步骤数减一', () => {
    click(byText(container, '交叉式'));
    const stepsBefore = container.querySelectorAll('.step-row').length;
    click(byText(container, '移除'));
    // 出现影响预览
    expect(container.querySelector('.edit-panel h3')?.textContent).toContain('影响预览');
    const commitBtn = byText(container, '确认应用改动');
    // 若存在待舍弃交叉, 未勾选时禁用
    const checkboxes = container.querySelectorAll('.impact-block.removed input[type=checkbox]');
    if (checkboxes.length > 0) {
      expect((commitBtn as HTMLButtonElement).disabled).toBe(true);
      checkboxes.forEach((cb) => click(cb));
    }
    expect((commitBtn as HTMLButtonElement).disabled).toBe(false);
    click(commitBtn);
    expect(container.querySelectorAll('.step-row').length).toBe(stepsBefore - 1);
  });

  it('保存后写入 localStorage, 新挂载实例能读回并继续改', () => {
    click(byText(container, '交叉式'));
    const nameInput = container.querySelector('.save-name') as HTMLInputElement;
    setInput(nameInput, '我的练习');
    click(byText(container, '保存当前穿法'));
    expect(localStorage.getItem('lacing-tutor:saved-index')).toContain('我的练习');

    // 新实例读取
    const c2 = document.createElement('div');
    document.body.appendChild(c2);
    const r2 = createRoot(c2);
    act(() => r2.render(<App />));
    const loadBtn = ([...c2.querySelectorAll('button')] as HTMLButtonElement[]).find((b) =>
      b.textContent?.includes('我的练习'),
    );
    expect(loadBtn).toBeTruthy();
    click(loadBtn!);
    expect(c2.querySelectorAll('.cross-mark').length).toBeGreaterThan(0);
    act(() => r2.unmount());
    c2.remove();
  });
});
