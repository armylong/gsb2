// 测量条件：设备 / 链路 / 浏览器 / CPU 节流。存 localStorage，重访另一个构建版本时
// 同一来源下条件依旧在，便于把两次测量并排比较。
export interface Conditions {
  device: string;
  linkProfile: string; // 与服务端 /api/stream 的 profile 参数对应
  cpuThrottle: string;
  note: string;
  updatedAt: number;
}

const KEY = 'ws-station:conditions';

export const LINK_PROFILES: Record<string, { label: string; kbps: number; delayMs: number }> = {
  lan: { label: '局域网（不限速）', kbps: 0, delayMs: 0 },
  fast4g: { label: '4G · 1.5 Mbps / 80ms', kbps: 1500, delayMs: 80 },
  slow: { label: '现场慢网 · 400 kbps / 400ms', kbps: 400, delayMs: 400 },
  edge: { label: '弱网 · 150 kbps / 800ms', kbps: 150, delayMs: 800 },
};

export const DEVICES = ['工位小屏 · 扫码枪', '主管工位 · 主屏', '备用安卓 PDA'];

export const CPU_PROFILES = ['不节流', '4× 降速', '6× 降速'];

export function loadConditions(): Conditions {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) return { ...defaultConditions(), ...(JSON.parse(raw) as Partial<Conditions>) };
  } catch {
    /* 存储不可用时退回默认值 */
  }
  return defaultConditions();
}

export function saveConditions(c: Conditions): void {
  localStorage.setItem(KEY, JSON.stringify({ ...c, updatedAt: Date.now() }));
}

export function defaultConditions(): Conditions {
  return {
    device: DEVICES[0],
    linkProfile: 'slow',
    cpuThrottle: CPU_PROFILES[0],
    note: '',
    updatedAt: 0,
  };
}
