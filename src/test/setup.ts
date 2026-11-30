import '@testing-library/jest-dom/vitest';

// jsdom 不实现 ResizeObserver，组件测试统一 mock useOverflow，
// 这里提供一个兜底实现，保证未 mock 时也不崩。
class ResizeObserverStub {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}
// @ts-ignore 测试环境桩，DOM 类型里 ResizeObserver 已存在但 jsdom 未实现
globalThis.ResizeObserver = ResizeObserverStub;

if (!('fonts' in document)) {
  Object.defineProperty(document, 'fonts', {
    value: { ready: Promise.resolve() },
    configurable: true,
  });
}

// jsdom 不实现滚动
if (!Element.prototype.scrollIntoView) {
  Element.prototype.scrollIntoView = function scrollIntoView() {};
}
