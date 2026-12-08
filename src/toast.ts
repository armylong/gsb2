// 轻量 toast 提示（无依赖）。
export function showToast(message: string, kind: 'info' | 'error' | 'success' = 'info', timeout = 3600): void {
  const root = document.getElementById('toast-root');
  if (!root) return;
  const el = document.createElement('div');
  el.className = `toast toast-${kind}`;
  el.role = 'status';
  el.textContent = message;
  root.appendChild(el);
  window.setTimeout(() => {
    el.classList.add('toast-leave');
    window.setTimeout(() => el.remove(), 260);
  }, timeout);
}
