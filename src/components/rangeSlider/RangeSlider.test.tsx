// @vitest-environment jsdom
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useState } from 'react';
import { RangeSlider } from './RangeSlider';
import { pointer } from './pointerTestUtils';
import type { RangeScale, RangeValues } from './logic';

const SCALE: RangeScale = { min: -20, max: 20, step: 1 };

function stubRect() {
  return {
    left: 0,
    top: 0,
    right: 100,
    bottom: 10,
    width: 100,
    height: 10,
    x: 0,
    y: 0,
    toJSON() {},
  } satisfies DOMRect;
}

interface HarnessProps {
  initial?: RangeValues;
  minGap?: number;
  dir?: 'ltr' | 'rtl';
  scale?: RangeScale;
}

function Harness({
  initial = { low: -8, high: 12 },
  minGap = 5,
  dir = 'ltr',
  scale = SCALE,
}: HarnessProps) {
  const [value, setValue] = useState<RangeValues>(initial);
  return (
    <>
      <RangeSlider
        id="under-test"
        scale={scale}
        value={value}
        minGap={minGap}
        dir={dir}
        lowLabel="低温端"
        highLabel="高温端"
        onChange={setValue}
        onCommit={setValue}
      />
      <button type="button" onClick={() => setValue(initial)}>
        重置
      </button>
    </>
  );
}

describe('RangeSlider 组件集成', () => {
  beforeEach(() => {
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(stubRect);
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('拖低手柄到轨道中点，量化到刻度并实时回调', () => {
    const onChange = vi.fn();
    const { getByRole } = render(
      <RangeSlider
        scale={SCALE}
        value={{ low: -8, high: 12 }}
        minGap={5}
        lowLabel="低温端"
        highLabel="高温端"
        onChange={onChange}
      />,
    );
    const lowThumb = getByRole('slider', { name: /低温端/ });

    pointer.down(lowThumb, 30);
    // clientX=50 → 比例 0.5 → 索引 20 → 值 0；high 在 32，gap=5 挡不住
    pointer.move(window, 50);
    expect(onChange).toHaveBeenCalledWith({ low: 0, high: 12 });

    pointer.up(window);
    expect(lowThumb.getAttribute('aria-valuenow')).toBe('0');
  });

  it('拖拽途中按 Escape 整体回到拖之前的值', () => {
    const onChange = vi.fn();
    const { getByRole } = render(
      <RangeSlider
        scale={SCALE}
        value={{ low: -8, high: 12 }}
        minGap={5}
        lowLabel="低温端"
        highLabel="高温端"
        onChange={onChange}
      />,
    );
    const lowThumb = getByRole('slider', { name: /低温端/ });

    pointer.down(lowThumb, 30);
    pointer.move(window, 50);
    expect(onChange).toHaveBeenLastCalledWith({ low: 0, high: 12 });

    fireEvent.keyDown(window, { key: 'Escape' });
    // 回滚到拖拽起点 -8
    expect(onChange).toHaveBeenLastCalledWith({ low: -8, high: 12 });
    expect(lowThumb.getAttribute('aria-valuenow')).toBe('-8');
  });

  it('pointercancel 与 Escape 一样回滚', () => {
    const onChange = vi.fn();
    const { getByRole } = render(
      <RangeSlider
        scale={SCALE}
        value={{ low: -8, high: 12 }}
        minGap={5}
        lowLabel="低温端"
        highLabel="高温端"
        onChange={onChange}
      />,
    );
    const lowThumb = getByRole('slider', { name: /低温端/ });
    pointer.down(lowThumb, 30);
    pointer.move(window, 50);
    pointer.cancel(window);
    expect(onChange).toHaveBeenLastCalledWith({ low: -8, high: 12 });
  });

  it('键盘调整手柄且焦点不跳到另一个手柄', () => {
    const { getByRole } = render(<Harness />);
    const lowThumb = getByRole('slider', { name: /低温端/ });
    const highThumb = getByRole('slider', { name: /高温端/ });

    lowThumb.focus();
    fireEvent.keyDown(lowThumb, { key: 'ArrowRight' });
    // -8 → -7
    expect(lowThumb.getAttribute('aria-valuenow')).toBe('-7');
    expect(document.activeElement).toBe(lowThumb);

    fireEvent.keyDown(lowThumb, { key: 'PageDown' });
    // -7 再退 10 格 → -17
    expect(lowThumb.getAttribute('aria-valuenow')).toBe('-17');
    expect(document.activeElement).toBe(lowThumb);
    expect(highThumb.getAttribute('aria-valuenow')).toBe('12');
  });

  it('Home/End 把手柄送到量程两端，且受间隔约束', () => {
    const { getByRole } = render(<Harness />);
    const lowThumb = getByRole('slider', { name: /低温端/ });
    const highThumb = getByRole('slider', { name: /高温端/ });

    lowThumb.focus();
    fireEvent.keyDown(lowThumb, { key: 'Home' });
    expect(lowThumb.getAttribute('aria-valuenow')).toBe('-20');

    highThumb.focus();
    fireEvent.keyDown(highThumb, { key: 'End' });
    expect(highThumb.getAttribute('aria-valuenow')).toBe('20');
    // 低手柄不受高手柄 End 影响
    expect(lowThumb.getAttribute('aria-valuenow')).toBe('-20');
  });

  it('数字框保留未写完的字面内容，确认后才进入正式范围', () => {
    const { getByLabelText, getByRole } = render(<Harness />);
    const lowInput = getByLabelText('低温端') as HTMLInputElement;
    const lowThumb = getByRole('slider', { name: /低温端/ });

    act(() => lowInput.focus());
    fireEvent.change(lowInput, { target: { value: '1.' } });
    expect(lowInput.value).toBe('1.');
    // 未写完，手柄值不变
    expect(lowThumb.getAttribute('aria-valuenow')).toBe('-8');

    // 失焦：半成品被丢弃，回到正式值
    fireEvent.blur(lowInput);
    expect(lowInput.value).toBe('-8');

    // 完整负数 + Enter 才提交
    act(() => lowInput.focus());
    fireEvent.change(lowInput, { target: { value: '-5' } });
    fireEvent.keyDown(lowInput, { key: 'Enter' });
    expect(lowThumb.getAttribute('aria-valuenow')).toBe('-5');
  });

  it('点轨道整段平移，撞到边缘保持原间隔', () => {
    const { getByRole, container } = render(<Harness />);
    const track = container.querySelector('.rs-track')!;
    const lowThumb = getByRole('slider', { name: /低温端/ });
    const highThumb = getByRole('slider', { name: /高温端/ });

    // 初始 ticks 12/32（间隔 20 格）。从索引 10 拖到索引 20，delta=+10，
    // 但高端只剩 8 格可走，实际平移 8 格 → 20/40，即值 0/20
    pointer.down(track, 25);
    pointer.move(window, 50);
    pointer.up(window);

    expect(lowThumb.getAttribute('aria-valuenow')).toBe('0');
    expect(highThumb.getAttribute('aria-valuenow')).toBe('20');
  });

  it('minGap=0 重合后两个手柄仍分别存在、可分别选中', () => {
    const { getAllByRole } = render(
      <Harness initial={{ low: 5, high: 5 }} minGap={0} />,
    );
    const sliders = getAllByRole('slider');
    expect(sliders).toHaveLength(2);
    expect(sliders[0]).not.toBe(sliders[1]);
    // 两个都仍可聚焦
    act(() => (sliders[0] as HTMLElement).focus());
    expect(document.activeElement).toBe(sliders[0]);
    act(() => (sliders[1] as HTMLElement).focus());
    expect(document.activeElement).toBe(sliders[1]);
  });

  it('重合后拖高手柄只动高手柄，不接管低手柄', () => {
    const onChange = vi.fn();
    const { getAllByRole } = render(
      <RangeSlider
        scale={SCALE}
        value={{ low: 5, high: 5 }}
        minGap={0}
        lowLabel="低温端"
        highLabel="高温端"
        onChange={onChange}
      />,
    );
    const [, highThumb] = getAllByRole('slider');
    pointer.down(highThumb!, 62.5);
    // 索引 30 → 值 10；低手柄留在 5
    pointer.move(window, 75);
    expect(onChange).toHaveBeenLastCalledWith({ low: 5, high: 10 });
  });

  it('RTL 下物理左缘对应量程最大值，与 LTR 镜像', () => {
    const onChange = vi.fn();
    const { getByRole } = render(
      <RangeSlider
        dir="rtl"
        scale={SCALE}
        value={{ low: -8, high: 12 }}
        minGap={0}
        lowLabel="低温端"
        highLabel="高温端"
        onChange={onChange}
      />,
    );
    const lowThumb = getByRole('slider', { name: /低温端/ });
    // clientX=100 在 RTL 下映射到索引 0；再移到 clientX=0 映射索引 40（值 20）。
    // 低手柄不能越过高手柄（值 12），minGap=0 时最多与它重合
    pointer.down(lowThumb, 100);
    pointer.move(window, 0);
    expect(onChange).toHaveBeenLastCalledWith({ low: 12, high: 12 });
  });

  it('RTL 下高手柄拖到物理左缘可到达量程最大值', () => {
    const onChange = vi.fn();
    const { getByRole } = render(
      <RangeSlider
        dir="rtl"
        scale={SCALE}
        value={{ low: -8, high: 12 }}
        minGap={0}
        lowLabel="低温端"
        highLabel="高温端"
        onChange={onChange}
      />,
    );
    const highThumb = getByRole('slider', { name: /高温端/ });
    // 高手柄没有更高的手柄挡路，物理左缘 clientX=0 → 索引 40 → 值 20
    pointer.down(highThumb, 100);
    pointer.move(window, 0);
    expect(onChange).toHaveBeenLastCalledWith({ low: -8, high: 20 });
  });

  it('整段平移撞到左缘时停在边缘且间隔不变', () => {
    const { getByRole, container } = render(
      <Harness initial={{ low: -18, high: -10 }} minGap={3} />,
    );
    const track = container.querySelector('.rs-track')!;
    const lowThumb = getByRole('slider', { name: /低温端/ });
    const highThumb = getByRole('slider', { name: /高温端/ });

    // 初始 ticks 2/10（间隔 8 格）。从索引 5 一路向左拖，低端只剩 2 格可走
    pointer.down(track, 12.5);
    pointer.move(window, 0);
    pointer.up(window);

    expect(lowThumb.getAttribute('aria-valuenow')).toBe('-20');
    expect(highThumb.getAttribute('aria-valuenow')).toBe('-12');
    // 间隔仍是 8 个刻度，没有被压缩
    expect(Number(highThumb.getAttribute('aria-valuenow')) -
      Number(lowThumb.getAttribute('aria-valuenow'))).toBe(8);
  });

  it('RTL 下物理右缘对应量程最小值', () => {
    const onChange = vi.fn();
    const { getByRole } = render(
      <RangeSlider
        dir="rtl"
        scale={SCALE}
        value={{ low: -8, high: 12 }}
        minGap={0}
        lowLabel="低温端"
        highLabel="高温端"
        onChange={onChange}
      />,
    );
    const lowThumb = getByRole('slider', { name: /低温端/ });
    pointer.down(lowThumb, 0);
    // 起点已在索引 40，向右（物理）拖到 clientX=100 → 索引 0 → 值 -20
    pointer.move(window, 100);
    expect(onChange).toHaveBeenLastCalledWith({ low: -20, high: 12 });
  });

  it('父表单重置 value 后组件回到初始值', () => {
    const { getByRole, getByText } = render(<Harness />);
    const lowThumb = getByRole('slider', { name: /低温端/ });

    lowThumb.focus();
    fireEvent.keyDown(lowThumb, { key: 'ArrowRight' });
    expect(lowThumb.getAttribute('aria-valuenow')).toBe('-7');

    fireEvent.click(getByText('重置'));
    expect(lowThumb.getAttribute('aria-valuenow')).toBe('-8');
  });

  it('父表单修改量程/步长后触发 onScaleAdjust 并就近量化', () => {
    const onScaleAdjust = vi.fn();
    const { rerender } = render(
      <RangeSlider
        scale={{ min: 0, max: 1, step: 0.1 }}
        value={{ low: 0.2, high: 0.7 }}
        lowLabel="低温端"
        highLabel="高温端"
        onChange={() => {}}
        onScaleAdjust={onScaleAdjust}
      />,
    );

    rerender(
      <RangeSlider
        scale={{ min: 0, max: 2, step: 0.25 }}
        value={{ low: 0.2, high: 0.7 }}
        lowLabel="低温端"
        highLabel="高温端"
        onChange={() => {}}
        onScaleAdjust={onScaleAdjust}
      />,
    );

    expect(onScaleAdjust).toHaveBeenCalledTimes(1);
    const [message, next] = onScaleAdjust.mock.calls[0]!;
    expect(message).toContain('→');
    // 0.2 → 0.25（索引1），0.7 → 0.75（索引3）
    expect(next).toEqual({ low: 0.25, high: 0.75 });
  });
});
