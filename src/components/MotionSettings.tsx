import { useCallback, useEffect, useRef, useState } from 'react';
import { useMotion } from '../motion/MotionContext';
import { ledger } from '../lib/ledger';
import { matrix } from '../lib/matrix';
import { browserScheduler, ValueTween } from '../lib/gate';
import { useStageHandle } from '../lib/useStageHandle';
import {
  OVERRIDE_LABEL,
  PROFILE_LABEL,
  TIMING,
  reasonLabel,
  type OverrideMode,
} from '../lib/timing';
import { PlayIcon, ReplayIcon } from './Icons';

const MODES: Array<{ value: OverrideMode; hint: string }> = [
  { value: 'system', hint: '读取系统设置并实时跟随' },
  { value: 'full', hint: '保留完整过渡' },
  { value: 'reduced', hint: '运动归零、即时落点' },
];

/**
 * 「中途切换落点探针」：一条 1.6s 的位移补间，剖面直接来自页面生效设置。
 * 补间走到一半切换覆盖档时，ValueTween.applyProfile 立即把位移落到目标终点，
 * 并写一条 mode-switch 落点记录 —— 需求 3 的可复现证据。
 */
function MotionProbe() {
  const { effective } = useMotion();
  const [pos, setPos] = useState(0);
  const tweenRef = useRef<ValueTween | null>(null);

  if (tweenRef.current === null) {
    tweenRef.current = new ValueTween(browserScheduler, {
      durationFor: (profile) => TIMING[profile].probeTravelMs,
      onUpdate: (value) => setPos(value),
      onSettle: (info) => {
        const where = info.target === 1 ? '终点' : '起点';
        ledger.log({
          example: 'probe',
          side: 'global',
          kind: 'settle',
          ready: true,
          gen: info.token,
          text: `设置探针${
            info.reason === 'mode-switch'
              ? '在补间中途切换剖面，已提前结算'
              : info.reason === 'instant'
                ? '以零时长即时完成'
                : '补间正常走完'
          }：位移落到${where}（${reasonLabel(info.reason)}，实测 ${Math.round(info.elapsedMs)}ms）· 现在可以继续操作。`,
        });
        matrix.set({
          id: 'probe',
          ready: true,
          target:
            info.target === 1
              ? `已到终点 · ${reasonLabel(info.reason)} · 可操作`
              : '探针在起点 · 已就绪',
        });
      },
      onStale: (staleToken, currentToken) => {
        ledger.log({
          example: 'probe',
          side: 'global',
          kind: 'stale',
          gen: staleToken,
          text: `探针的过期补间通知 #${staleToken} 到达，当前令牌 #${currentToken}，已丢弃且未改写位置。`,
        });
      },
    });
  }

  // 生效剖面变化（系统变化或本页覆盖切换）时，对在飞补间做即时结算。
  useEffect(() => {
    tweenRef.current?.applyProfile(effective);
  }, [effective]);

  const play = useCallback(() => {
    const tween = tweenRef.current;
    if (!tween) return;
    matrix.set({
      id: 'probe',
      ready: false,
      target: `补间中 → 终点（剖面：${PROFILE_LABEL[effective]}，${TIMING[effective].probeTravelMs}ms）`,
    });
    ledger.log({
      example: 'probe',
      side: 'global',
      kind: 'action',
      text: `播放设置探针：位移补间开始（生效剖面=${PROFILE_LABEL[effective]}，时长 ${TIMING[effective].probeTravelMs}ms）。可在中途切换上方开关。`,
    });
    tween.runTo(1, effective);
  }, [effective]);

  const resetProbe = useCallback((announce: boolean) => {
    tweenRef.current?.reset();
    setPos(0);
    matrix.set({ id: 'probe', ready: true, target: '探针在起点 · 已就绪' });
    if (announce) {
      ledger.log({
        example: 'probe',
        side: 'global',
        kind: 'action',
        text: '设置探针已复位到起点，可以再次播放。',
      });
    }
  }, []);

  useStageHandle('probe', {
    dispatch: (action) => {
      if (action.type === 'play') play();
      else resetProbe(false);
    },
    reset: () => resetProbe(false),
  });

  return (
    <div className="probe" data-testid="motion-probe">
      <div className="probe__head">
        <h3>中途切换落点探针</h3>
        <span className="probe__profile">当前剖面：{PROFILE_LABEL[effective]}</span>
      </div>
      <p className="probe__desc">
        点击播放后，在补间走到一半时切换左侧动效档位：进行中的位移会立即落到终点并记录
        <code>mode-switch</code>，随后仍可再次播放。
      </p>
      <div
        className="probe__track"
        role="img"
        aria-label={`探针位移进度 ${Math.round(pos * 100)}%`}
      >
        <span className="probe__end probe__end--start" aria-hidden="true">
          起点
        </span>
        <span className="probe__rail" aria-hidden="true">
          <span className="probe__dot" style={{ left: `${pos * 100}%` }} />
        </span>
        <span className="probe__end probe__end--end" aria-hidden="true">
          终点
        </span>
      </div>
      <div className="probe__controls">
        <button type="button" className="btn btn--primary" data-probe-play onClick={play}>
          <PlayIcon size={15} />
          播放 {TIMING.full.probeTravelMs / 1000}s 补间
        </button>
        <button type="button" className="btn btn--ghost" data-probe-reset onClick={() => resetProbe(true)}>
          <ReplayIcon size={15} />
          复位
        </button>
        <span className="probe__percent" aria-hidden="true">
          {Math.round(pos * 100)}%
        </span>
      </div>
    </div>
  );
}

export function MotionSettings() {
  const { systemReduced, override, effective, setOverride } = useMotion();

  return (
    <section className="settings-card chrome-anim" id="settings" aria-labelledby="settings-title">
      <div className="settings__controls">
        <h2 id="settings-title" className="section-title">
          动效偏好
        </h2>
        <p className="settings__system">
          系统 <code>(prefers-reduced-motion: reduce)</code>：
          <span className={systemReduced ? 'tag tag--reduced' : 'tag tag--full'}>
            {systemReduced ? '已开启减少动态' : '未开启减少动态'}
          </span>
          <span className="settings__effective">
            本页生效：<strong>{PROFILE_LABEL[effective]}</strong>
          </span>
        </p>
        <div className="segmented" role="group" aria-label="本页动效覆盖开关">
          {MODES.map((mode) => {
            const active = override === mode.value;
            return (
              <button
                key={mode.value}
                type="button"
                className={`segmented__btn ${active ? 'is-active' : ''}`}
                aria-pressed={active}
                data-override={mode.value}
                title={mode.hint}
                onClick={() => setOverride(mode.value)}
              >
                <span className="segmented__label">{OVERRIDE_LABEL[mode.value]}</span>
                <span className="segmented__hint">{mode.hint}</span>
              </button>
            );
          })}
        </div>
        <p className="settings__note">
          默认跟随系统并实时监听变化；手动覆盖会保存在本浏览器。切换设置不会重置示例状态，
          正在进行的过渡按新剖面给出明确落点。
        </p>
      </div>
      <MotionProbe />
    </section>
  );
}
