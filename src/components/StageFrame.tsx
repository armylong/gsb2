import type { ReactNode } from 'react';
import {
  EXAMPLE_META,
  PROFILE_LABEL,
  type ExampleId,
  type MotionProfile,
  type StageSide,
} from '../engine/timing';
import { rigProfiles } from '../state/registry';
import type { StageStatus } from '../state/registry';
import { Icon } from './Icon';

interface StageFrameProps {
  example: ExampleId;
  side: StageSide;
  profile: MotionProfile;
  status: StageStatus;
  onReset: () => void;
  resultLine: ReactNode;
  children: ReactNode;
}

export function StatusChip({ status }: { status: StageStatus }) {
  return (
    <span
      className={`chip ${status.busy ? 'chip--busy' : 'chip--ready'}`}
      title={status.phase}
      aria-live="off"
    >
      <span className="chip__dot" />
      {status.busy ? '过渡中' : '可操作'}
    </span>
  );
}

export function StageFrame({
  example,
  side,
  profile,
  status,
  onReset,
  resultLine,
  children,
}: StageFrameProps) {
  const meta = EXAMPLE_META[example];
  const profileHint =
    profile === 'full'
      ? '完整动效：保留位移与过渡，作为对照基准'
      : '减少动态：运动归零、即时落点；信息与阅读时长不变';

  return (
    <article className="stage" data-profile={profile} aria-label={`${meta.title} · ${PROFILE_LABEL[profile]}栏`}>
      <header className="stage__head">
        <div className="stage__identity">
          <span className="stage__side-letter" aria-hidden="true">
            {side === 'full' ? 'A' : 'B'}
          </span>
          <span className="stage__name">{PROFILE_LABEL[profile]}</span>
          <span className="stage__profile-badge" title={profileHint}>
            {profile === 'full' ? 'motion: full' : 'motion: reduced'}
          </span>
        </div>
        <div className="stage__tools">
          <div
            className={`mini-seg ${profile === 'full' ? 'seg--full' : ''}`}
            role="group"
            aria-label={`切换本栏动效剖面（${meta.title}）`}
          >
            <button
              type="button"
              aria-pressed={profile === 'full'}
              title="本栏使用完整动效"
              onClick={() => rigProfiles.set(example, side, 'full')}
            >
              完整
            </button>
            <button
              type="button"
              aria-pressed={profile === 'reduced'}
              title="本栏使用减少动态（可在动画中途切换，观察落点）"
              onClick={() => rigProfiles.set(example, side, 'reduced')}
            >
              减少
            </button>
          </div>
          <StatusChip status={status} />
          <button
            type="button"
            className="icon-btn"
            onClick={onReset}
            aria-label={`重置「${meta.title}」${PROFILE_LABEL[profile]}栏到初始状态`}
            title="恢复初始状态（会一并清掉未显示的提示）"
          >
            <Icon name="reset" size={15} />
          </button>
        </div>
      </header>

      <div className="stage__body">{children}</div>

      <footer className="stage__result">
        <Icon name="eye" size={13} />
        <span>
          当前落点：<strong>{status.landing}</strong>
        </span>
        <span aria-hidden="true" style={{ marginLeft: 'auto' }}>
          {resultLine}
        </span>
      </footer>
    </article>
  );
}
