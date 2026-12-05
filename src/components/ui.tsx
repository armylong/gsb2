import type { ReactNode } from 'react'
import { LEVEL_WORDS } from '../engine/explain'
import type { Role } from '../engine/types'

/** 熟悉度等级：5 个小点 + 文字 */
export function LevelDots({ level, size = 'sm' }: { level: number; size?: 'sm' | 'xs' }) {
  return (
    <span className={`level-dots level-dots--${size}`} title={`熟悉度 ${level}/5 · ${LEVEL_WORDS[level] ?? ''}`}>
      {[1, 2, 3, 4, 5].map((i) => (
        <span key={i} className={`dot ${i <= level ? 'dot--on' : 'dot--off'}`} />
      ))}
    </span>
  )
}

export function LevelText({ level }: { level: number }) {
  return <span className="level-text">{level} 级·{LEVEL_WORDS[level] ?? ''}</span>
}

export function RolePill({ role, children }: { role: Role; children?: ReactNode }) {
  return (
    <span className={`role-pill role-pill--${role}`}>
      <span className="role-pill__dot" aria-hidden />
      {children ?? (role === 'lead' ? '起读' : '接读')}
    </span>
  )
}

export function Card({
  title,
  icon,
  extra,
  children,
  className = '',
  id,
}: {
  title?: ReactNode
  icon?: ReactNode
  extra?: ReactNode
  children: ReactNode
  className?: string
  id?: string
}) {
  return (
    <section className={`card ${className}`} id={id}>
      {title !== undefined && (
        <header className="card__header">
          <h2 className="card__title">
            {icon ? <span className="card__icon">{icon}</span> : null}
            {title}
          </h2>
          {extra ? <div className="card__extra">{extra}</div> : null}
        </header>
      )}
      <div className="card__body">{children}</div>
    </section>
  )
}

export function MetricChip({
  tone = 'neutral',
  label,
  value,
  title,
  testId,
}: {
  tone?: 'neutral' | 'good' | 'bad' | 'warn' | 'info'
  label: string
  value: ReactNode
  title?: string
  testId?: string
}) {
  return (
    <span className={`metric-chip metric-chip--${tone}`} title={title} data-testid={testId}>
      <span className="metric-chip__value">{value}</span>
      <span className="metric-chip__label">{label}</span>
    </span>
  )
}

export function Button({
  children,
  onClick,
  variant = 'default',
  size = 'md',
  disabled,
  type = 'button',
  testId,
  title,
  className = '',
}: {
  children: ReactNode
  onClick?: () => void
  variant?: 'primary' | 'default' | 'ghost' | 'danger' | 'success'
  size?: 'sm' | 'md' | 'lg'
  disabled?: boolean
  type?: 'button' | 'submit'
  testId?: string
  title?: string
  className?: string
}) {
  return (
    <button
      type={type}
      title={title}
      data-testid={testId}
      disabled={disabled}
      onClick={onClick}
      className={`btn btn--${variant} btn--${size} ${className}`}
    >
      {children}
    </button>
  )
}
