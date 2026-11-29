import type { ReactNode } from 'react';
import type { MaterialCard, TriState } from '../core/types';
import { CheckIcon, MinusIcon } from './icons';

export function TriCheckbox({
  state,
  label,
  onToggle,
  size = 'md',
}: {
  state: TriState;
  label: string;
  onToggle: () => void;
  size?: 'sm' | 'md';
}) {
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={state === 'indeterminate' ? 'mixed' : state === 'checked'}
      aria-label={label}
      className={`tri-check tri-${state} tri-${size}`}
      onClick={(event) => {
        event.stopPropagation();
        onToggle();
      }}
    >
      {state === 'checked' && <CheckIcon />}
      {state === 'indeterminate' && <MinusIcon />}
    </button>
  );
}

export function Badge({
  children,
  tone = 'neutral',
}: {
  children: ReactNode;
  tone?: 'neutral' | 'accent' | 'warn' | 'good' | 'muted' | 'info';
}) {
  return <span className={`badge badge-${tone}`}>{children}</span>;
}

export function CardTile({
  card,
  size = 36,
  muted = false,
}: {
  card: MaterialCard;
  size?: number;
  muted?: boolean;
}) {
  return (
    <span
      className={`card-tile${muted ? ' card-tile-muted' : ''}`}
      style={{
        width: size,
        height: size,
        fontSize: Math.round(size * 0.42),
        background: muted
          ? 'color-mix(in srgb, hsl(' + card.hue + ' 34% 72%) 26%, white)'
          : `linear-gradient(145deg, hsl(${card.hue} 46% 90%), hsl(${card.hue} 42% 76%))`,
        color: `hsl(${card.hue} 46% 27%)`,
        borderColor: `hsl(${card.hue} 38% 76%)`,
      }}
      aria-hidden
    >
      {card.icon}
    </span>
  );
}

export function IconButton({
  label,
  onClick,
  children,
  tone = 'plain',
  disabled,
}: {
  label: string;
  onClick: () => void;
  children: ReactNode;
  tone?: 'plain' | 'danger' | 'accent';
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      className={`icon-btn icon-btn-${tone}`}
      title={label}
      aria-label={label}
      onClick={onClick}
      disabled={disabled}
    >
      {children}
    </button>
  );
}

export function EmptyState({ title, hint }: { title: string; hint?: string }) {
  return (
    <div className="empty-state">
      <div className="empty-mark">空</div>
      <div>
        <p>{title}</p>
        {hint && <small>{hint}</small>}
      </div>
    </div>
  );
}
