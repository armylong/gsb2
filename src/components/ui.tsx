import { useEffect, useRef, useState, type ReactNode } from 'react';

/** 两段式确认按钮：第一次点击进入“确认”态，第二次才执行；超时自动复位 */
export function ConfirmButton({
  onConfirm,
  children,
  className = 'btn',
  disabled,
  confirmText = '再点一次确认',
  title,
}: {
  onConfirm: () => void;
  children: ReactNode;
  className?: string;
  disabled?: boolean;
  confirmText?: string;
  title?: string;
}) {
  const [armed, setArmed] = useState(false);
  const timer = useRef<number | null>(null);

  useEffect(() => () => {
    if (timer.current != null) window.clearTimeout(timer.current);
  }, []);

  const handleClick = () => {
    if (disabled) return;
    if (!armed) {
      setArmed(true);
      timer.current = window.setTimeout(() => setArmed(false), 2800);
      return;
    }
    if (timer.current != null) window.clearTimeout(timer.current);
    setArmed(false);
    onConfirm();
  };

  return (
    <button
      type="button"
      className={`${className} ${armed ? 'armed' : ''}`}
      onClick={handleClick}
      disabled={disabled}
      title={title}
    >
      {armed ? confirmText : children}
    </button>
  );
}

export interface ToastData {
  id: number;
  text: string;
  kind: 'info' | 'ok' | 'warn';
}

export function ToastStack({ toasts }: { toasts: ToastData[] }) {
  return (
    <div className="toast-stack" aria-live="polite">
      {toasts.map((t) => (
        <div key={t.id} className={`toast ${t.kind}`}>
          {t.kind === 'ok' ? '✓ ' : t.kind === 'warn' ? '⚠ ' : '• '}
          {t.text}
        </div>
      ))}
    </div>
  );
}
