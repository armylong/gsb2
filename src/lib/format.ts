export function formatClock(ts: number): string {
  return new Date(ts).toLocaleTimeString('zh-CN', { hour12: false });
}

export function formatSeconds(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)} 毫秒`;
  return `${(ms / 1000).toFixed(1)} 秒`;
}

export function formatRelative(ts: number, now: number): string {
  const delta = Math.max(0, now - ts);
  if (delta < 1000) return '刚刚';
  if (delta < 60_000) return `${Math.round(delta / 1000)} 秒前`;
  return `${Math.round(delta / 60_000)} 分钟前`;
}

export function stepLabel(index: number, count: number): string {
  return `第 ${index + 1} / ${count} 步`;
}

export function directionLabel(direction: 'forward' | 'backward' | 'same'): string {
  switch (direction) {
    case 'forward':
      return '向前发布';
    case 'backward':
      return '倒回发布';
    case 'same':
      return '同一步修订';
  }
}

export function positiveInt(value: string | null | undefined, fallback: string): string {
  if (!value) return fallback;
  const trimmed = value.trim();
  return /^[0-9]{1,6}$/.test(trimmed) ? trimmed : fallback;
}
