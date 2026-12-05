import type { ReactNode } from 'react';
import { useMatrixCells } from '../lib/matrix';
import { PROFILE_LABEL, type MotionProfile } from '../lib/timing';

interface StagePaneProps {
  /** 与桥接注册表 / 矩阵一致的栏位 id，如 `expand:full`。 */
  id: string;
  profile: MotionProfile;
  /** 栏位固定标题，如「普通动效版」。 */
  title: string;
  subtitle: string;
  onProfileChange: (profile: MotionProfile) => void;
  children: ReactNode;
}

/**
 * 一个对照栏的外壳：A/B 标记、本栏剖面小开关、实时就绪状态条与内容区。
 * 状态条直接订阅就绪矩阵，结算后显示「✓ 可操作」。
 */
export function StagePane({ id, profile, title, subtitle, onProfileChange, children }: StagePaneProps) {
  const cells = useMatrixCells();
  const cell = cells.find((c) => c.id === id);
  const ready = cell?.ready ?? true;
  const target = cell?.target ?? '已就绪';
  const isFull = profile === 'full';

  return (
    <section
      className={`stage stage--${profile}`}
      data-stage-id={id}
      data-profile={profile}
      aria-label={`${title}（${PROFILE_LABEL[profile]}）`}
    >
      <header className="stage__head">
        <div className="stage__identity">
          <span className={`stage__letter ${isFull ? 'stage__letter--full' : 'stage__letter--reduced'}`}>
            {isFull ? 'A' : 'B'}
          </span>
          <div className="stage__titles">
            <h3>{title}</h3>
            <p>{subtitle}</p>
          </div>
        </div>
        <div
          className="profile-switch"
          role="group"
          aria-label={`${title}的本栏动效剖面，可在过渡中途切换`}
        >
          <button
            type="button"
            className="profile-switch__btn"
            aria-pressed={isFull}
            data-pane-profile="full"
            onClick={() => onProfileChange('full')}
            title="把本栏切到完整动效（可在动画中途切换）"
          >
            普通
          </button>
          <button
            type="button"
            className="profile-switch__btn"
            aria-pressed={!isFull}
            data-pane-profile="reduced"
            onClick={() => onProfileChange('reduced')}
            title="把本栏切到减少动态（过渡即时落点）"
          >
            减少
          </button>
        </div>
      </header>

      <div className={`stage__status ${ready ? 'is-ready' : 'is-busy'}`} data-ready={String(ready)}>
        <span className="stage__status-dot" aria-hidden="true" />
        <span className="stage__status-target">{target}</span>
        <span className="stage__status-chip">{ready ? '✓ 可操作' : '过渡中 · 仍可点击'}</span>
      </div>

      <div className="stage__body">{children}</div>
    </section>
  );
}
