// 全局 UI 状态。renderToken 每次视图/批次切换递增，
// 所有异步回调都必须核对自己持有的 token，过期结果直接丢弃（换批次防覆盖的第一道闸）。
import { emit } from './debug.js';

const state = {
  view: 'overview', // 'overview' | 'batch'
  activeBatchId: null,
  strategy: 'lazy', // 'lazy' | 'eager'
  renderToken: 0,
  manifest: null,
};

const listeners = new Set();

export function getState() {
  return state;
}

export function subscribe(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function notify() {
  for (const fn of listeners) fn(state);
}

export function setManifest(manifest) {
  state.manifest = manifest;
  notify();
}

export function newRenderToken() {
  state.renderToken += 1;
  return state.renderToken;
}

export function getRenderToken() {
  return state.renderToken;
}

export function openBatch(batchId) {
  state.view = 'batch';
  state.activeBatchId = batchId;
  const token = newRenderToken();
  emit('navigate', { view: 'batch', batchId, token });
  notify();
  return token;
}

export function backToOverview() {
  state.view = 'overview';
  state.activeBatchId = null;
  const token = newRenderToken();
  emit('navigate', { view: 'overview', token });
  notify();
  return token;
}

export function setStrategy(strategy) {
  if (strategy !== 'lazy' && strategy !== 'eager') return;
  state.strategy = strategy;
  emit('strategy', { strategy });
  notify();
}
