import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import {
  ToastController,
  TOAST_PRESETS,
  type ToastViewSnapshot,
  type ToastTone,
} from '../lib/toastController';
import { browserScheduler } from '../lib/gate';
import { ledger } from '../lib/ledger';
import { matrix } from '../lib/matrix';
import { lab } from '../lib/bridge';
import { useStageHandle } from '../lib/useStageHandle';
import { EXAMPLE_META, TIMING, TOAST_READ_SECONDS, type MotionProfile, type PaneSide } from '../lib/timing';
import { StagePane } from '../components/StagePane';
import { CheckIcon, CloseIcon, InfoIcon, ResetIcon, SendIcon, WarningIcon } from '../components/Icons';

const sideName = (side: PaneSide) => (side === 'full' ? '普通栏' : '减少栏');

function toastCellTarget(s: ToastViewSnapshot): { ready: boolean; target: string } {
  const queueN = s.waiting.length;
  if (s.rendered) {
    if (s.phase === 'exiting') {
      return { ready: false, target: `「${s.rendered.title}」退场中…` };
    }
    return {
      ready: true,
      target: `展示中「${s.rendered.title}」· 阅读 ${TOAST_READ_SECONDS}s${
        queueN > 0 ? ` · 排队 ${queueN}` : ''
      } · 可继续操作`,
    };
  }
  return {
    ready: true,
    target: queueN > 0 ? `队列 ${queueN} 条待显示` : '提示区为空 · 已就绪',
  };
}

function ToneIcon({ tone, size = 16 }: { tone: ToastTone; size?: number }) {
  if (tone === 'success') return <CheckIcon size={size} />;
  if (tone === 'warning') return <WarningIcon size={size} />;
  return <InfoIcon size={size} />;
}

function ToastPane({ side }: { side: PaneSide }) {
  const cellId = `toast:${side}`;
  const [profile, setProfileState] = useState<MotionProfile>(side);
  const sendBtnRef = useRef<HTMLButtonElement | null>(null);
  const cardRef = useRef<HTMLDivElement | null>(null);
  const localSeq = useRef(0);

  const controllerRef = useRef<ToastController | null>(null);
  if (controllerRef.current === null) {
    const controller = new ToastController(
      browserScheduler,
      { readMs: TIMING[side].toastReadMs, exitMs: TIMING[side].toastExitMs },
      {
        onShow: (msg, depth) => {
          ledger.log({
            example: 'toast',
            side,
            kind: 'queue',
            ready: true,
            text: `[${sideName(side)}] 提示「${msg.title}」开始展示，正文 ${msg.body.length} 字，阅读时长 ${TOAST_READ_SECONDS}s（与剖面无关）${
              depth > 0 ? `；其后还有 ${depth} 条排队` : ''
            }。`,
          });
          const snap = controllerRef.current?.getSnapshot();
          if (snap) matrix.set({ id: cellId, ...toastCellTarget(snap) });
        },
        onQueue: (msg, depth) => {
          ledger.log({
            example: 'toast',
            side,
            kind: 'queue',
            text: `[${sideName(side)}] 「${msg.title}」进入排队（队列深度 ${depth}），当前提示读完后按顺序展示。`,
          });
          const snap = controllerRef.current?.getSnapshot();
          if (snap) matrix.set({ id: cellId, ...toastCellTarget(snap) });
        },
        onAdvance: (from, to) => {
          ledger.log({
            example: 'toast',
            side,
            kind: 'settle',
            ready: true,
            text: to
              ? `[${sideName(side)}] 「${from?.title ?? ''}」结束阅读，队列推进到「${to.title}」（同样停留 ${TOAST_READ_SECONDS}s）· 可继续操作。`
              : `[${sideName(side)}] 提示队列已全部读完 / 关闭，提示区回到空态 · 可继续操作。`,
          });
          const snap = controllerRef.current?.getSnapshot();
          if (snap) matrix.set({ id: cellId, ...toastCellTarget(snap) });
        },
        onReset: () => {
          matrix.reset(cellId, '提示区为空 · 已就绪');
          ledger.log({
            example: 'toast',
            side,
            kind: 'reset',
            text: `[${sideName(side)}] 提示控制器已重置：正在展示与排队未显示的消息、阅读与退场计时器全部清空。`,
          });
        },
        onStale: (tag) => {
          ledger.log({
            example: 'toast',
            side,
            kind: 'stale',
            text: `[${sideName(side)}] 提示${tag}计时器的过期回调到达，代际已失效，未推进队列。`,
          });
        },
      },
    );
    controllerRef.current = controller;
  }
  const controller = controllerRef.current;
  const snap = useSyncExternalStore(controller.subscribe, controller.getSnapshot);

  useEffect(() => {
    controller.applyProfile(profile);
  }, [profile, controller]);

  useStageHandle(cellId, {
    dispatch: (action) => {
      if (action.type === 'send') {
        const index =
          action.preset ?? localSeq.current++ % TOAST_PRESETS.length;
        controller.enqueue(TOAST_PRESETS[index % TOAST_PRESETS.length]);
      } else if (action.type === 'burst') {
        for (const index of action.presets) {
          controller.enqueue(TOAST_PRESETS[index % TOAST_PRESETS.length]);
        }
      }
    },
    reset: () => {
      controller.reset();
      setProfileState(side);
    },
    setProfile: (p) => setProfileState(p),
  });

  const handleClose = () => {
    const focusWasInside = cardRef.current?.contains(document.activeElement) ?? false;
    controller.closeActive();
    if (focusWasInside) {
      window.setTimeout(() => sendBtnRef.current?.focus(), 0);
    }
  };

  return (
    <StagePane
      id={cellId}
      profile={profile}
      title={side === 'full' ? '普通动效版' : '减少动态版'}
      subtitle={side === 'full' ? '240ms 进 / 220ms 出；阅读 5.2s' : '进出即时；阅读仍是 5.2s，文案一条不少'}
      onProfileChange={setProfileState}
    >
      <div className="toast-toolbar">
        <button
          type="button"
          className="btn btn--primary"
          ref={sendBtnRef}
          data-toast-send
          onClick={() => {
            const index = localSeq.current++ % TOAST_PRESETS.length;
            controller.enqueue(TOAST_PRESETS[index]);
          }}
        >
          <SendIcon size={14} />
          发送一条
        </button>
        <button
          type="button"
          className="btn"
          data-toast-burst-pane
          onClick={() => {
            const start = localSeq.current % TOAST_PRESETS.length;
            localSeq.current += 3;
            controller.enqueue(TOAST_PRESETS[start]);
            controller.enqueue(TOAST_PRESETS[(start + 1) % TOAST_PRESETS.length]);
            controller.enqueue(TOAST_PRESETS[(start + 2) % TOAST_PRESETS.length]);
          }}
        >
          连发 3 条
        </button>
      </div>

      <div
        className="toast-dock"
        aria-live="polite"
        aria-relevant="additions removals"
        aria-label={`${sideName(side)}临时提示区`}
        style={{
          ['--toast-enter' as string]: `${TIMING[profile].toastEnterMs}ms`,
          ['--toast-exit' as string]: `${TIMING[profile].toastExitMs}ms`,
        }}
      >
        {snap.rendered ? (
          <div
            key={snap.showKey}
            ref={cardRef}
            className={`toast toast--${snap.rendered.tone}${snap.phase === 'exiting' ? ' toast--exit' : ''}`}
            data-toast-card
            data-toast-id={snap.rendered.id}
            role="status"
          >
            <span className={`toast__icon toast__icon--${snap.rendered.tone}`}>
              <ToneIcon tone={snap.rendered.tone} />
            </span>
            <div className="toast__body">
              <div className="toast__head">
                <strong className="toast__title">{snap.rendered.title}</strong>
                <span className="toast__readtime">阅读 {TOAST_READ_SECONDS}s</span>
              </div>
              <p className="toast__text">{snap.rendered.body}</p>
              <div className="toast__readbar" aria-hidden="true">
                <i style={{ animationDuration: `${TIMING.full.toastReadMs}ms` }} />
              </div>
            </div>
            <button
              type="button"
              className="toast__close"
              data-toast-close
              aria-label={`关闭提示：${snap.rendered.title}`}
              onClick={handleClose}
            >
              <CloseIcon size={15} />
            </button>
          </div>
        ) : (
          <p className="toast-dock__hint">
            暂无临时提示 —— 点「发送一条」，或用上方同步工具条同时触发两栏。
          </p>
        )}

        {snap.waiting.length > 0 && (
          <div className="toast-queue">
            <span className="queue-badge" data-queue-badge>
              排队 {snap.waiting.length}
            </span>
            <ul className="queue-list" aria-label="等待展示的提示">
              {snap.waiting.map((msg) => (
                <li key={msg.id}>
                  <span className={`queue-dot queue-dot--${msg.tone}`} aria-hidden="true" />
                  {msg.title}
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </StagePane>
  );
}

export function ToastSection() {
  const meta = EXAMPLE_META.toast;
  const syncSeq = useRef(0);
  return (
    <section className="example-card chrome-anim" id={meta.anchor} aria-labelledby="toast-title">
      <header className="example-card__head">
        <div className="example-card__heading">
          <span className="example-index">{meta.index}</span>
          <div>
            <h2 id="toast-title">{meta.title}</h2>
            <p>{meta.question}</p>
          </div>
        </div>
        <div className="example-card__actions">
          <div className="sync-bar" role="group" aria-label="临时提示两栏同步工具条">
            <button
              type="button"
              className="btn btn--primary"
              data-sync="toast-sync-one"
              onClick={() => {
                const preset = syncSeq.current++ % TOAST_PRESETS.length;
                lab.dispatchPair('toast', { type: 'send', preset });
              }}
            >
              <SendIcon size={14} />
              同步发一条
            </button>
            <button
              type="button"
              className="btn"
              data-sync="toast-sync-burst"
              onClick={() => lab.dispatchPair('toast', { type: 'burst', presets: [0, 1, 2] })}
            >
              同步连发 3 条
            </button>
          </div>
          <button
            type="button"
            className="btn btn--ghost example-reset"
            data-reset="toast"
            onClick={() => lab.resetExample('toast')}
          >
            <ResetIcon size={14} />
            重置本例
          </button>
        </div>
        <p className="sync-hint">
          {meta.syncHint}；每条提示两边都停留 {TOAST_READ_SECONDS} 秒，重置会连排队中尚未显示的消息一起清掉。
        </p>
      </header>
      <div className="compare-grid">
        <ToastPane side="full" />
        <ToastPane side="reduced" />
      </div>
    </section>
  );
}
