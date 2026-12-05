import { act } from '@testing-library/react';

/**
 * jsdom v25 没有 PointerEvent 构造器，fireEvent.pointerDown 派发的事件
 * 不会触发 React 的 onPointerDown。这里用 MouseEvent 模拟指针事件
 * （组件内部只依赖 clientX / button / pointerId 过滤，而测试环境的事件
 * 没有 pointerId，组件对 undefined 做了放行）。
 */
function dispatchPointer(
  target: Element | Window | Document,
  type: 'pointerdown' | 'pointermove' | 'pointerup' | 'pointercancel',
  init: { clientX?: number; button?: number; bubbles?: boolean } = {},
) {
  const event = new MouseEvent(type, {
    bubbles: init.bubbles ?? true,
    cancelable: true,
    clientX: init.clientX ?? 0,
    button: init.button ?? 0,
  });
  act(() => {
    target.dispatchEvent(event);
  });
}

export const pointer = {
  down: (target: Element | Window | Document, clientX = 0, button = 0) =>
    dispatchPointer(target, 'pointerdown', { clientX, button }),
  move: (target: Element | Window | Document, clientX = 0) =>
    dispatchPointer(target, 'pointermove', { clientX }),
  up: (target: Element | Window | Document, clientX = 0) =>
    dispatchPointer(target, 'pointerup', { clientX }),
  cancel: (target: Element | Window | Document, clientX = 0) =>
    dispatchPointer(target, 'pointercancel', { clientX }),
};
