import { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import { PROFILE_LABEL, TIMING, type StageSide } from '../engine/timing';
import {
  INITIAL_TOAST_QUEUE,
  TOAST_PRESETS,
  toastQueueReducer,
  type ToastMessage,
} from '../engine/toastQueue';
import type { ToastAction } from './actions';
import { stageId, useRigProfile } from '../state/registry';
import { useRegisteredStage } from '../state/useRegisteredStage';
import { useLogger, useStageBridge } from '../state/hooks';
import { StageFrame } from '../components/StageFrame';
import { Icon } from '../components/Icon';

const TONE_ICON = { info: 'info', success: 'success', warning: 'warning' } as const;

interface TimerBag {
  read: ReturnType<typeof setTimeout> | null;
  exit: ReturnType<typeof setTimeout> | null;
}

export function ToastStage({ side }: { side: StageSide }) {
  const example = 'toast' as const;
  const id = stageId(example, side);
  const motion = useRigProfile(example, side);
  const log = useLogger(example, side);
  const bridge = useStageBridge(id);

  const [queue, dispatchQueue] = useReducer(toastQueueReducer, INITIAL_TOAST_QUEUE);
  const [leavingId, setLeavingId] = useState<number | null>(null);
  const timersRef = useRef<TimerBag>({ read: null, exit: null });
  const motionRef = useRef(motion);
  motionRef.current = motion;
  // 每栏各自维护「自发推送」的序号；同步工具条对两栏派发相同动作，
  // 两栏序号同步增长，从而保证同步触发时文案一致。
  const showSeqRef = useRef(0);

  const triggerRef = useRef<HTMLButtonElement | null>(null);

  const readMs = TIMING[motion].toastReadMs; // 两剖面相同
  const motionMs = TIMING[motion].toastMotionMs;
  const exitMs = TIMING[motion].toastExitMs;

  const clearTimers = useCallback(() => {
    if (timersRef.current.read !== null) clearTimeout(timersRef.current.read);
    if (timersRef.current.exit !== null) clearTimeout(timersRef.current.exit);
    timersRef.current = { read: null, exit: null };
  }, []);

  /** 走完退场动画后，把当前条移出队列并提升下一条 */
  const removeActive = useCallback(
    (messageId: number, reason: 'read' | 'manual') => {
      const exitMs = TIMING[motionRef.current].toastExitMs;
      setLeavingId(messageId);
      log(
        'toast',
        reason === 'read'
          ? `提示 #${messageId} 已读满 ${TIMING.full.toastReadMs}ms，开始退场（两种剖面阅读时长一致）`
          : `手动关闭提示 #${messageId}，开始退场`,
        { ms: TIMING.full.toastReadMs },
      );
      if (timersRef.current.exit !== null) clearTimeout(timersRef.current.exit);
      timersRef.current.exit = setTimeout(() => {
        timersRef.current.exit = null;
        setLeavingId(null);
        dispatchQueue({ type: 'dismiss', id: messageId });
      }, exitMs);
    },
    [log],
  );

  // 当前展示的消息变化时：记录展示事件并启动「足够读」的阅读计时
  const active = queue.active;
  useEffect(() => {
    if (!active) {
      bridge.update({ busy: false, phase: '就绪', landing: '无展示中的提示', token: 0 });
      return;
    }
    setLeavingId(null);
    bridge.update({
      busy: false,
      phase: `提示 #${active.id} 展示中（阅读 ${TIMING.full.toastReadMs / 1000}s）`,
      landing: `提示：${active.title}`,
      token: active.id,
    });
    log(
      'toast',
      `展示提示 #${active.id}「${active.title}」 · ${PROFILE_LABEL[motionRef.current]} · 阅读停留 ${TIMING.full.toastReadMs}ms（不因减少动态缩短）`,
      { ms: TIMING.full.toastReadMs, ready: true },
    );

    if (timersRef.current.read !== null) clearTimeout(timersRef.current.read);
    timersRef.current.read = setTimeout(() => {
      timersRef.current.read = null;
      removeActive(active.id, 'read');
    }, TIMING.full.toastReadMs);

    return () => {
      if (timersRef.current.read !== null) {
        clearTimeout(timersRef.current.read);
        timersRef.current.read = null;
      }
    };
    // 只在当前消息 id 变化时重新计时；motion 变化不重置阅读时间
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active?.id]);

  // 卸载清理
  useEffect(() => clearTimers, [clearTimers]);

  const showPreset = useCallback(
    (presetIndex?: number, source = '操作') => {
      const index =
        presetIndex ??
        (() => {
          const picked = showSeqRef.current % TOAST_PRESETS.length;
          showSeqRef.current += 1;
          return picked;
        })();
      const preset = TOAST_PRESETS[index % TOAST_PRESETS.length]!;
      const willQueue = queue.active !== null;
      dispatchQueue({ type: 'enqueue', message: preset });
      log(
        'intent',
        `${source} → 推送提示「${preset.title}」${willQueue ? '（当前有消息展示中，进入排队）' : '（立即展示）'}`,
      );
    },
    [log, queue.active],
  );

  const burst = useCallback(
    (count = 3, source = '连发') => {
      // 固定取前 count 条，保证两栏同步连发时内容完全一致
      for (let i = 0; i < count; i += 1) {
        const preset = TOAST_PRESETS[i % TOAST_PRESETS.length]!;
        dispatchQueue({ type: 'enqueue', message: preset });
      }
      log('intent', `${source} → 连续入队 ${count} 条提示；排队消息会依次获得完整阅读时间`);
    },
    [log],
  );

  const closeActive = useCallback(() => {
    const current = queue.active;
    if (!current) return;
    if (timersRef.current.exit !== null) return; // 退场中，忽略重复关闭
    if (timersRef.current.read !== null) {
      clearTimeout(timersRef.current.read);
      timersRef.current.read = null;
    }
    removeActive(current.id, 'manual');
  }, [queue.active, removeActive]);

  const reset = useCallback(() => {
    clearTimers();
    setLeavingId(null);
    dispatchQueue({ type: 'reset' });
    bridge.update({ busy: false, phase: '就绪', landing: '初始状态：队列已清空', token: 0 });
    log(
      'reset',
      '恢复初始状态：关闭正在展示的提示，并丢弃所有还未显示的排队消息（含阅读/退场计时器）',
    );
  }, [bridge, clearTimers, log]);

  useRegisteredStage(id, {
    dispatch: (action: ToastAction) => {
      switch (action.type) {
        case 'show':
          showPreset(action.preset, action.source ?? '同步工具条');
          break;
        case 'burst':
          burst(action.count ?? 3, action.source ?? '同步连发');
          break;
        case 'close':
          if (action.id !== undefined && queue.active?.id === action.id) closeActive();
          else if (action.id === undefined) closeActive();
          break;
        case 'reset':
          reset();
          break;
      }
    },
    reset,
    getStatus: bridge.getStatus,
  });

  const firstProfile = useRef(true);
  useEffect(() => {
    if (firstProfile.current) {
      firstProfile.current = false;
      return;
    }
    log('mode', `本栏剖面切换为「${PROFILE_LABEL[motion]}」：提示阅读时长保持 ${TIMING.full.toastReadMs}ms 不变`);
  }, [motion, log]);

  const isLeaving = active !== null && leavingId === active.id;

  return (
    <StageFrame
      example={example}
      side={side}
      profile={motion}
      status={bridge.status}
      onReset={reset}
      resultLine={queue.waiting.length > 0 ? `排队 ${queue.waiting.length}` : '队列空'}
    >
      <div className="toast-dock">
        {active === null && (
          <p className="toast-dock__hint">
            暂无提示。点击下方按钮或顶部「同步发一条提示」，两栏会同时收到相同消息。
          </p>
        )}
        {active !== null && (
          <ToastCard
            key={active.id}
            message={active}
            leaving={isLeaving}
            readMs={readMs}
            motionMs={motionMs}
            exitMs={exitMs}
            onClose={closeActive}
            onClosedFocus={() => triggerRef.current?.focus()}
          />
        )}
      </div>

      <div className="toast-queue-meta">
        <span className={`queue-badge ${queue.waiting.length > 0 ? 'queue-badge--waiting' : ''}`}>
          排队 {queue.waiting.length}
        </span>
        <span>已处理 {queue.dismissed.length} 条</span>
        <span>阅读时长 {readMs / 1000}s · 两栏一致</span>
      </div>

      <div className="toast-actions">
        <button
          type="button"
          className="btn btn--primary btn--sm"
          ref={triggerRef}
          onClick={() => showPreset()}
        >
          <Icon name="bell" size={14} />
          发一条提示
        </button>
        <button type="button" className="btn btn--sm" onClick={() => burst(3)}>
          <Icon name="list" size={14} />
          连发 3 条（制造排队）
        </button>
        <button
          type="button"
          className="btn btn--sm btn--ghost"
          onClick={closeActive}
          disabled={active === null}
        >
          <Icon name="close" size={14} />
          关闭当前
        </button>
      </div>
    </StageFrame>
  );
}

interface ToastCardProps {
  message: ToastMessage;
  leaving: boolean;
  readMs: number;
  motionMs: number;
  exitMs: number;
  onClose: () => void;
  /** 关闭按钮激活后把焦点还给本栏的「发一条提示」入口 */
  onClosedFocus: () => void;
}

function ToastCard({
  message,
  leaving,
  readMs,
  motionMs,
  exitMs,
  onClose,
  onClosedFocus,
}: ToastCardProps) {
  const iconName = TONE_ICON[message.tone];
  return (
    <div
      className={`toast ${leaving ? 'toast--leaving' : ''}`}
      data-tone={message.tone}
      role="status"
      aria-live="polite"
      style={{
        ['--toast-ms' as string]: `${motionMs}ms`,
        ['--toast-exit-ms' as string]: `${exitMs}ms`,
        ['--read-ms' as string]: `${readMs}ms`,
      }}
    >
      <span className="toast__icon">
        <Icon name={iconName} size={16} />
      </span>
      <div className="toast__body">
        <div className="toast__title">
          {message.title}
          <span className="toast__readtime">阅读 {readMs / 1000}s</span>
        </div>
        <p className="toast__text">{message.body}</p>
      </div>
      <button
        type="button"
        className="toast__close"
        onClick={() => {
          onClose();
          onClosedFocus();
        }}
        aria-label={`关闭提示：${message.title}`}
      >
        <Icon name="close" size={15} />
      </button>
      <div className="toast__countdown" aria-hidden="true">
        <div className="toast__countdown-bar" />
      </div>
    </div>
  );
}
