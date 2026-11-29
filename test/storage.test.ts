/** 持久化往返测试: 保存 -> 重新加载 -> 观看方向/草案/盒型一致 */
import assert from 'node:assert';
import { createInitialState, STORAGE_KEY } from '../src/seed';
import { loadState, saveState } from '../src/storage';

const store = new Map<string, string>();
(globalThis as Record<string, unknown>).localStorage = {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => void store.set(k, v),
  removeItem: (k: string) => void store.delete(k),
};

const state = createInitialState();
state.narrowSide = 'B';
state.currentGridId = 'g5x3';
state.boxes['g6x4'].items[0].draft = true;
saveState(state);

assert.equal(store.has(STORAGE_KEY), true);
const restored = loadState();
assert.equal(restored.narrowSide, 'B', '观看方向应恢复');
assert.equal(restored.currentGridId, 'g5x3', '盒型应恢复');
assert.equal(restored.boxes['g6x4'].items[0].draft, true, '草案应恢复');
assert.equal(restored.boxes['g6x4'].items[7].draft, true, '内置草案应保留');

// 脏数据回退到初始状态
store.set(STORAGE_KEY, '{not-json');
const fallback = loadState();
assert.equal(fallback.version, 1);
assert.equal(fallback.currentGridId, createInitialState().currentGridId);

console.log('✓ 持久化往返与脏数据回退全部通过');
