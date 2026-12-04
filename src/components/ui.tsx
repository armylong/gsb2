import type { ButtonHTMLAttributes, CSSProperties, ReactNode, SelectHTMLAttributes } from 'react';
import { useEffect } from 'react';

export function cx(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(' ');
}

type Tone = 'neutral' | 'green' | 'amber' | 'red' | 'blue' | 'purple' | 'teal';

const toneClass: Record<Tone, string> = {
  neutral: 'badge-neutral',
  green: 'badge-green',
  amber: 'badge-amber',
  red: 'badge-red',
  blue: 'badge-blue',
  purple: 'badge-purple',
  teal: 'badge-teal',
};

export function Badge({
  tone = 'neutral',
  children,
  title,
  style,
}: {
  tone?: Tone;
  children: ReactNode;
  title?: string;
  style?: CSSProperties;
}) {
  return (
    <span className={cx('badge', toneClass[tone])} title={title} style={style}>
      {children}
    </span>
  );
}

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: 'primary' | 'secondary' | 'ghost' | 'danger' | 'dark';
  size?: 'sm' | 'md' | 'lg';
}

export function Button({ variant = 'secondary', size = 'md', className, ...rest }: ButtonProps) {
  return (
    <button
      className={cx('btn', `btn-${variant}`, size === 'sm' && 'btn-sm', size === 'lg' && 'btn-lg', className)}
      {...rest}
    />
  );
}

export function Card({
  title,
  actions,
  children,
  className,
  bodyClassName,
  id,
}: {
  title?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
  bodyClassName?: string;
  id?: string;
}) {
  return (
    <section className={cx('card', className)} id={id}>
      {(title || actions) && (
        <header className="card-head">
          <h2 className="card-title">{title}</h2>
          {actions && <div className="card-actions">{actions}</div>}
        </header>
      )}
      <div className={cx('card-body', bodyClassName)}>{children}</div>
    </section>
  );
}

interface SelectProps extends SelectHTMLAttributes<HTMLSelectElement> {
  children: ReactNode;
}

export function Select({ className, children, ...rest }: SelectProps) {
  return (
    <span className="select-wrap">
      <select className={cx('select', className)} {...rest}>
        {children}
      </select>
      <svg className="select-caret" width="12" height="8" viewBox="0 0 12 8" fill="none" aria-hidden>
        <path d="M1 1.5L6 6.5L11 1.5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    </span>
  );
}

export function Stat({
  label,
  value,
  tone = 'neutral',
  onClick,
  active,
  hint,
}: {
  label: ReactNode;
  value: ReactNode;
  tone?: Tone;
  onClick?: () => void;
  active?: boolean;
  hint?: string;
}) {
  const inner = (
    <>
      <span className={cx('stat-value', `stat-tone-${tone}`)}>{value}</span>
      <span className="stat-label">{label}</span>
      {hint && <span className="stat-hint">{hint}</span>}
    </>
  );
  if (onClick) {
    return (
      <button type="button" className={cx('stat', 'stat-clickable', active && 'stat-active')} onClick={onClick} title={hint}>
        {inner}
      </button>
    );
  }
  return <div className={cx('stat', active && 'stat-active')}>{inner}</div>;
}

export function Modal({
  open,
  onClose,
  title,
  children,
  width = 720,
}: {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  children: ReactNode;
  width?: number;
}) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;
  return (
    <div className="modal-overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal" style={{ maxWidth: width }} role="dialog" aria-modal="true">
        <header className="modal-head">
          <h3>{title}</h3>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="关闭">
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
              <path d="M3 3L13 13M13 3L3 13" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
            </svg>
          </button>
        </header>
        <div className="modal-body">{children}</div>
      </div>
    </div>
  );
}

export function EmptyState({ icon, title, desc, action }: { icon?: ReactNode; title: ReactNode; desc?: ReactNode; action?: ReactNode }) {
  return (
    <div className="empty-state">
      {icon && <div className="empty-icon">{icon}</div>}
      <div className="empty-title">{title}</div>
      {desc && <div className="empty-desc">{desc}</div>}
      {action && <div className="empty-action">{action}</div>}
    </div>
  );
}

export function SourceDot({ loaded, complete }: { loaded: boolean; complete?: boolean }) {
  return <span className={cx('source-dot', loaded ? (complete ? 'dot-ok' : 'dot-loaded') : 'dot-empty')} title={loaded ? (complete ? '已对应列' : '已载入') : '未载入'} />;
}
