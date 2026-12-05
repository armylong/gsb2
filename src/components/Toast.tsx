import { useEffect } from 'react';
import type { Toast } from '../lib/model-types';
import { CheckIcon, WarnIcon, InfoIcon, CloseIcon } from './icons';

interface ToastStackProps {
  toasts: Toast[];
  onDismiss: (id: number) => void;
}

export function ToastStack({ toasts, onDismiss }: ToastStackProps) {
  return (
    <div className="toast-stack" role="status" aria-live="polite">
      {toasts.map((t) => (
        <ToastItem key={t.id} toast={t} onDismiss={onDismiss} />
      ))}
    </div>
  );
}

function ToastItem({ toast, onDismiss }: { toast: Toast; onDismiss: (id: number) => void }) {
  useEffect(() => {
    const timer = window.setTimeout(() => onDismiss(toast.id), 4200);
    return () => window.clearTimeout(timer);
  }, [toast.id, onDismiss]);

  const Icon = toast.kind === 'success' ? CheckIcon : toast.kind === 'warn' || toast.kind === 'error' ? WarnIcon : InfoIcon;
  return (
    <div className={`toast toast--${toast.kind}`} role={toast.kind === 'error' ? 'alert' : undefined}>
      <span className="toast__icon">
        <Icon size={16} />
      </span>
      <span className="toast__text">{toast.text}</span>
      <button type="button" className="toast__close" onClick={() => onDismiss(toast.id)} aria-label="关闭提示">
        <CloseIcon size={13} />
      </button>
    </div>
  );
}
