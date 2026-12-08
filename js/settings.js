// settings.js —— 全局可观察设置：预载策略、减弱动态效果（手动开关与系统偏好取“或”）
import { logEvent } from './telemetry.js';

const STORAGE_KEY = 'paper-bridge-settings';

function saved() {
  try { return JSON.parse(localStorage.getItem(STORAGE_KEY)) || {}; }
  catch { return {}; }
}

// URL 查询参数优先级最高，便于测试在全新上下文里隔离策略：
//   ?strategy=eager|idle|on-demand  ?motion=reduced
function urlOverrides() {
  const params = new URLSearchParams(location.search);
  const out = {};
  if (['eager', 'idle', 'on-demand'].includes(params.get('strategy'))) {
    out.strategy = params.get('strategy');
  }
  if (params.get('motion') === 'reduced') out.manualReducedMotion = true;
  return out;
}

const state = Object.assign(
  { strategy: 'on-demand', manualReducedMotion: false },
  saved(),
  urlOverrides()
);

const systemReduced = () =>
  typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

const subs = new Set();

function emit(reason) {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); } catch { /* 隐私模式等 */ }
  logEvent('settings:change', { ...state, reason, systemReduced: systemReduced() });
  subs.forEach((fn) => fn(getSnapshot()));
}

export function getSnapshot() {
  return {
    strategy: state.strategy,
    manualReducedMotion: state.manualReducedMotion,
    reducedMotion: state.manualReducedMotion || systemReduced(),
  };
}

export function setStrategy(strategy) {
  if (state.strategy === strategy) return;
  state.strategy = strategy;
  emit('strategy-select');
}

export function setManualReducedMotion(on) {
  state.manualReducedMotion = !!on;
  emit('motion-toggle');
}

export function subscribe(fn) {
  subs.add(fn);
  return () => subs.delete(fn);
}

if (typeof matchMedia === 'function') {
  const mq = matchMedia('(prefers-reduced-motion: reduce)');
  const onChange = () => emit('system-motion-change');
  mq.addEventListener ? mq.addEventListener('change', onChange) : mq.addListener(onChange);
}
