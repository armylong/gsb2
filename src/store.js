// 跨视图共享的尺寸设置：说明页手动表单与试姿页控件绑定同一份状态，
// 切换摄像头/本地样片来源时不会重置（需求 4 的一致性基础）。
import { normalizeInput } from './recommend.js';
import { mark } from './telemetry.js';

const STORAGE_KEY = 'mirror-fit-settings-v1';

const DEFAULT_STATE = {
  heightCm: 170,
  distanceCm: 160,
  purpose: 'full',
};

function load() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULT_STATE };
    const parsed = JSON.parse(raw);
    const normalized = normalizeInput(parsed);
    return { ...DEFAULT_STATE, ...normalized };
  } catch {
    return { ...DEFAULT_STATE };
  }
}

class SettingsStore extends EventTarget {
  constructor() {
    super();
    this._state = load();
  }

  get() {
    return { ...this._state };
  }

  update(patch = {}, { source = 'unknown' } = {}) {
    const next = normalizeInput({ ...this._state, ...patch });
    const changed =
      next.heightCm !== this._state.heightCm ||
      next.distanceCm !== this._state.distanceCm ||
      next.purpose !== this._state.purpose;
    this._state = next;
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    } catch {
      /* 隐私模式等场景下持久化失败不影响演练 */
    }
    if (changed) {
      mark('settings:change', { source, ...next });
      this.dispatchEvent(new CustomEvent('change', { detail: this.get() }));
    }
    return this.get();
  }

  subscribe(fn) {
    const handler = (event) => fn(event.detail);
    this.addEventListener('change', handler);
    return () => this.removeEventListener('change', handler);
  }
}

export const settings = new SettingsStore();
