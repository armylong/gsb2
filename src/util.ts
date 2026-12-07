export function fmtTime(t: number | null): string {
  if (t === null) return '—';
  return new Date(t).toLocaleTimeString('zh-CN', { hour12: false });
}
