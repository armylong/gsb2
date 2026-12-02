import { useCallback, useEffect, useRef, useState } from 'react';
import { TIMING } from '../engine/timing';
import { ValueTween, browserScheduler } from '../engine/gate';
import { useMotionSettings } from '../motion/MotionSettings';
import { ledger } from '../state/ledger';
import { stageRegistry } from '../state/registry';
import { useRegisteredStage } from '../state/useRegisteredStage';
import { Icon } from './Icon';

const PROBE_ID = 'system:probe';
const MARKER_WIDTH = 46;
const TRACK_PADDING = 14;

type ProbePhase = 'idle' | 'running' | 'settled';

/**
 * 动效探针：用与例子相同的 ValueTween 引擎跑一段位移。
 * 它的剖面直接来自页面设置（系统 / 覆盖），因此在动画中途切换覆盖开关时，
 * 能直观看到「当前操作立即落到终点」。
 */
export function MotionProbe() {
  const { effective, override } = useMotionSettings();
  const [progress, setProgress] = useState(0);
  const [phase, setPhase] = useState<ProbePhase>('idle');
  const [profile, setProfile] = useState(effective);
  const trackRef = useRef<HTMLDivElement | null>(null);
  const [travelPx, setTravelPx] = useState(220);

  const tweenRef = useRef<ValueTween | null>(null);
  if (tweenRef.current === null) {
    tweenRef.current = new ValueTween(browserScheduler, {
      durationFor: (p) => TIMING[p].travelMs,
      onUpdate: (value) => setProgress(value),
      onSettle: (info) => {
        setPhase('settled');
        setProgress(info.target);
        stageRegistry.setStatus(PROBE_ID, {
          busy: false,
          phase: info.reason === 'mode-switch' ? '设置切换 → 已落到终点' : '位移完成',
          landing: info.target === 1 ? '探针停在终点' : '探针回到起点',
          token: info.token,
        });
        ledger.push({
          example: 'system',
          side: 'global',
          kind: 'settle',
          text:
            info.reason === 'mode-switch'
              ? `探针在动画中途切换剖面：进行中的位移按目标「终点」即时落点（令牌 #${info.token}），之后可继续操作`
              : `探针位移完成 · 令牌 #${info.token} · 耗时 ${Math.round(info.elapsedMs)}ms · 已可继续操作`,
          token: info.token,
          ms: Math.round(info.elapsedMs),
          ready: true,
        });
      },
      onStale: (stale, current) => {
        ledger.push({
          example: 'system',
          side: 'global',
          kind: 'stale',
          text: `探针丢弃过时补间通知 #${stale}（当前 #${current}）`,
          token: stale,
        });
      },
    });
  }

  // 测量可移动距离
  useEffect(() => {
    const measure = () => {
      const width = trackRef.current?.clientWidth ?? 300;
      setTravelPx(Math.max(0, width - MARKER_WIDTH - TRACK_PADDING * 2));
    };
    measure();
    const observer = new ResizeObserver(measure);
    if (trackRef.current) observer.observe(trackRef.current);
    return () => observer.disconnect();
  }, []);

  // 设置（系统或覆盖）变化：若正在位移且新剖面为 reduced，立即落点
  useEffect(() => {
    setProfile(effective);
    const landed = tweenRef.current?.applyProfile(effective) ?? false;
    if (landed) {
      setPhase('settled');
    }
  }, [effective]);

  useEffect(() => () => tweenRef.current?.dispose(), []);

  const play = useCallback(() => {
    const tween = tweenRef.current;
    if (!tween) return;
    // 已在终点时「重播」：先回起点再跑，保证能看到完整一段
    if (tween.currentValue >= 0.999) {
      tween.reset();
    }
    setPhase('running');
    stageRegistry.setStatus(PROBE_ID, {
      busy: true,
      phase: `探针位移中 · ${profile === 'full' ? '完整动效' : '减少动态'}`,
      landing: profile === 'full' ? '探针 → 终点' : '探针即时到终点',
      token: 0,
    });
    ledger.push({
      example: 'system',
      side: 'global',
      kind: 'intent',
      text: `探针播放位移 · 当前剖面 ${profile === 'full' ? '完整动效（1400ms）' : '减少动态（0ms 即时）'}`,
    });
    tween.runTo(1, profile);
  }, [profile]);

  const resetProbe = useCallback(() => {
    tweenRef.current?.reset();
    setPhase('idle');
    setProgress(0);
    stageRegistry.setStatus(PROBE_ID, {
      busy: false,
      phase: '就绪',
      landing: '探针在起点',
      token: 0,
    });
    ledger.push({ example: 'system', side: 'global', kind: 'reset', text: '探针复位到起点' });
  }, []);

  useRegisteredStage(PROBE_ID, {
    dispatch: (action: { type: 'play' | 'reset' }) => {
      if (action.type === 'play') play();
      else resetProbe();
    },
    reset: resetProbe,
    getStatus: () =>
      stageRegistry.getStatus(PROBE_ID) ?? {
        busy: false,
        phase: '就绪',
        landing: '探针在起点',
        token: 0,
      },
  });

  const percent = Math.round(progress * 100);
  const isSystem = override === 'system';

  return (
    <div className="probe">
      <div className="probe__track-labels" aria-hidden="true">
        <span>起点</span>
        <span>终点</span>
      </div>
      <div className="probe__track-wrap" ref={trackRef} data-profile={profile}>
        <span
          className="probe__marker"
          style={{ transform: `translateX(${progress * travelPx}px)` }}
        >
          <Icon name="columns" size={22} />
        </span>
      </div>

      <div className="probe__meta">
        <span>
          剖面：<strong>{profile === 'full' ? '完整' : '减少'}</strong>
          {isSystem ? '（跟随系统）' : '（本页覆盖）'}
        </span>
        <div className="probe__progress" aria-hidden="true">
          <div className="probe__progress-bar" style={{ width: `${percent}%` }} />
        </div>
        <span>{percent}%</span>
        <span aria-live="polite">
          {phase === 'running' ? '位移进行中' : phase === 'settled' ? '已落点' : '待播放'}
        </span>
      </div>

      <div className="probe__actions">
        <button type="button" className="btn btn--primary btn--sm" onClick={play}>
          <Icon name={phase === 'settled' ? 'replay' : 'play'} size={14} />
          {phase === 'settled' ? '重播位移' : '播放位移'}
        </button>
        <button type="button" className="btn btn--sm btn--ghost" onClick={resetProbe}>
          <Icon name="reset" size={14} />
          复位
        </button>
      </div>
    </div>
  );
}
