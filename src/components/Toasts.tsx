import { store, useAppState } from '../store';
import type { ToastKind } from '../types';

const TOAST_ICON: Record<ToastKind, string> = {
  success: '✅',
  info: 'ℹ️',
  warn: '⚠️',
  error: '⛔',
};

/** 全局执行回执 Toast：命令动作发生后给出具体、可读的结果。 */
export function Toasts() {
  const toasts = useAppState().toasts;
  return (
    <div className="toast-stack" aria-live="polite" aria-atomic="false">
      {toasts.map((t) => (
        <div key={t.id} className={`toast toast-${t.kind}`} role="status">
          <span className="toast-icon">{TOAST_ICON[t.kind]}</span>
          <div className="toast-text">
            <div className="toast-title">{t.title}</div>
            {t.detail && <div className="toast-detail">{t.detail}</div>}
          </div>
          <button type="button" className="toast-close" aria-label="关闭提示" onClick={() => store.dismissToast(t.id)}>
            ×
          </button>
        </div>
      ))}
    </div>
  );
}
