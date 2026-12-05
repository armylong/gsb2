import { afterEach, vi } from 'vitest';
import { config } from '@vue/test-utils';

class ResizeObserverStub {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}
vi.stubGlobal('ResizeObserver', ResizeObserverStub);
vi.stubGlobal('structuredClone', (v: unknown) => JSON.parse(JSON.stringify(v)));

afterEach(() => {
  localStorage.clear();
  config.global.stubs = {};
});
