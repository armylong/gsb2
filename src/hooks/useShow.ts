import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import type { DisplayPresence, Lease, SceneSnapshot, ShowConfig, StepDraft } from '../domain/types';
import { getProgram, getStepByIndex } from '../domain/programs';
import { createLivenessChannel, type LivenessChannel } from '../sync/liveness';
import {
  DISPLAY_HEARTBEAT_MS,
  LEASE_HEARTBEAT_MS,
  acknowledgeDisplay,
  claimLease,
  ensureShow,
  getStoreVersion,
  heartbeatDisplay,
  heartbeatLease,
  leaseHealth,
  leaveDisplay,
  loadDraftRecord,
  readConfig,
  readDisplayDelay,
  readLease,
  readPresences,
  readScreen,
  registerDisplay,
  releaseLease,
  retainedPresences,
  saveDraftRecord,
  subscribeShowStore,
} from '../sync/store';

export function randomId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export function useNow(intervalMs = 1000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), intervalMs);
    return () => window.clearInterval(timer);
  }, [intervalMs]);
  return now;
}

export function useStoreVersion(): number {
  return useSyncExternalStore(subscribeShowStore, getStoreVersion, getStoreVersion);
}

/** 不触发渲染的可变引用容器。 */
function useMutable<T>(initial: T) {
  return useState(() => ({ current: initial }))[0];
}

export interface ShowSnapshot {
  config: ShowConfig | null;
  screen: SceneSnapshot | null;
  lease: Lease | null;
  presences: DisplayPresence[];
  now: number;
}

export function useShowSnapshot(showId: string, programId: string, tickMs = 500): ShowSnapshot {
  const version = useStoreVersion();
  const now = useNow(tickMs);
  useEffect(() => {
    ensureShow(showId, programId);
  }, [showId, programId]);
  return useMemo(
    () => ({
      config: readConfig(showId),
      screen: readScreen(showId),
      lease: readLease(showId),
      presences: retainedPresences(readPresences(showId), now),
      now,
    }),
    [showId, version, now],
  );
}

export interface ControlSession {
  ownerId: string;
  isOwner: boolean;
  canTakeOver: boolean;
  /** 原控制窗口心跳过期，但存活探测仍能联系到它。 */
  holderResponsive: boolean;
  message: string;
  takeOver: () => void;
}

const LIVE_PROBE_TIMEOUT_MS = 400;
const LIVE_PROBE_INTERVAL_MS = 1500;

/**
 * 控制端租约生命周期：
 * 打开时若无主则自动取得；有人持有则只读；关闭/刷新时释放。
 *
 * 接管只在“原窗口确实退出”后发生：
 * - 租约已释放（原窗口正常关闭 / 刷新）→ 立即可接管；
 * - 租约心跳过期 → 先用 BroadcastChannel 探测原控制窗口是否还活着。
 *   浏览器会把后台标签页的定时器节流到约每分钟一次，只看租约会把“还开着
 *   只是切到后台”的窗口误判为离线，这里的探测可以避免误接管。
 */
export function useControlSession(showId: string, lease: Lease | null, now: number): ControlSession {
  const [ownerId] = useState(randomId);
  const [message, setMessage] = useState('');
  const [holderAlive, setHolderAlive] = useState<boolean | null>(null);
  const ownerRef = useMutable(false);
  const releaseTimer = useMutable<number | null>(null);
  const channelRef = useMutable<LivenessChannel | null>(null);
  const lastProbeRef = useMutable(0);
  const version = useStoreVersion();

  const cancelPendingRelease = useCallback(() => {
    if (releaseTimer.current !== null) {
      window.clearTimeout(releaseTimer.current);
      releaseTimer.current = null;
    }
  }, [releaseTimer]);

  // 存活探测通道：只有当前租约持有人才有资格回应 ping。
  useEffect(() => {
    const channel = createLivenessChannel(showId);
    channelRef.current = channel;
    const stop = channel.respond(() => ownerRef.current);
    return () => {
      stop();
      channel.close();
      if (channelRef.current === channel) channelRef.current = null;
    };
  }, [channelRef, showId]);

  const probeHolder = useCallback(
    async (): Promise<boolean> => {
      const channel = channelRef.current;
      if (!channel) return false;
      lastProbeRef.current = Date.now();
      return channel.probe(LIVE_PROBE_TIMEOUT_MS);
    },
    [channelRef, lastProbeRef],
  );

  const claim = useCallback(
    (announce: boolean) => {
      // StrictMode 会先执行一次 cleanup 再重新建立 effect；取得控制权时必须
      // 取消上一次 cleanup 排队的释放，否则会把刚拿到的租约又释放掉。
      cancelPendingRelease();
      const result = claimLease(showId, ownerId);
      if (result.ok) {
        ownerRef.current = true;
        setHolderAlive(true);
        setMessage(
          announce
            ? `已接管控制权：${result.lease.ownerLabel} · 第 ${result.lease.epoch} 轮`
            : `本窗口持有控制权：${result.lease.ownerLabel} · 第 ${result.lease.epoch} 轮`,
        );
        return true;
      }
      ownerRef.current = false;
      setMessage(`「${result.lease.ownerLabel}」正在控制本场，本窗口只读`);
      return false;
    },
    [cancelPendingRelease, ownerId, showId],
  );

  const claimIfSafe = useCallback(
    async (announce: boolean) => {
      const existing = readLease(showId);
      const health = leaseHealth(existing, Date.now());
      if (health === 'active' && existing && existing.ownerId !== ownerId) {
        ownerRef.current = false;
        setHolderAlive(true);
        setMessage(`「${existing.ownerLabel}」正在控制本场，本窗口只读`);
        return false;
      }
      if (health === 'stale') {
        const alive = await probeHolder();
        if (alive) {
          ownerRef.current = false;
          setHolderAlive(true);
          setMessage(
            `「${existing?.ownerLabel ?? '另一个控制窗口'}」仍在运行（后台节流导致心跳过期），暂不接管`,
          );
          return false;
        }
      }
      return claim(announce);
    },
    [claim, ownerId, probeHolder, showId],
  );

  // 取得租约 + 心跳 + 释放。
  useEffect(() => {
    let cancelled = false;
    cancelPendingRelease();
    void claimIfSafe(false).then(() => {
      if (cancelled) return;
    });

    const heartbeat = window.setInterval(() => {
      if (ownerRef.current) heartbeatLease(showId, ownerId);
    }, LEASE_HEARTBEAT_MS);

    const onVisible = () => {
      if (document.visibilityState !== 'visible') return;
      if (ownerRef.current) {
        heartbeatLease(showId, ownerId);
      } else {
        void claimIfSafe(false);
      }
    };
    const onPageHide = () => {
      if (ownerRef.current) releaseLease(showId, ownerId);
    };

    // 延迟一点再释放：StrictMode 的成对 effect 会立刻重新建立，
    // 新一次 setup 会取消这个排队中的释放；真正卸载/关闭时才生效。
    const scheduleRelease = () => {
      if (!ownerRef.current) return;
      cancelPendingRelease();
      releaseTimer.current = window.setTimeout(() => {
        releaseTimer.current = null;
        if (ownerRef.current) releaseLease(showId, ownerId);
      }, 0);
    };

    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('pagehide', onPageHide);
    return () => {
      cancelled = true;
      window.clearInterval(heartbeat);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('pagehide', onPageHide);
      scheduleRelease();
    };
  }, [cancelPendingRelease, claimIfSafe, ownerId, releaseTimer, showId]);

  // 其他窗口写入存储后核对本窗口是否仍是租约持有人（处理同刻抢注的竞态）。
  useEffect(() => {
    if (!ownerRef.current) return;
    const current = readLease(showId);
    if (!current) {
      // 场次被重置（或数据被清空）时，原控制窗口重新取得控制权。
      void claimIfSafe(false);
      return;
    }
    if (current.ownerId !== ownerId || current.releasedAt !== null) {
      ownerRef.current = false;
      setMessage(`控制权已转到「${current.ownerLabel}」`);
    }
  }, [claimIfSafe, ownerId, showId, version]);

  // 只读窗口持续核对：租约过期时探测原窗口是否仍在运行，避免误接管。
  useEffect(() => {
    if (ownerRef.current) return;
    const current = readLease(showId);
    const health = leaseHealth(current, now);
    if (health === 'active') {
      setHolderAlive(true);
      return;
    }
    if (health === 'none' || health === 'released') {
      setHolderAlive(false);
      return;
    }
    if (Date.now() - lastProbeRef.current < LIVE_PROBE_INTERVAL_MS) return;
    let cancelled = false;
    void probeHolder().then((alive) => {
      if (!cancelled) setHolderAlive(alive);
    });
    return () => {
      cancelled = true;
    };
  }, [lastProbeRef, now, ownerId, probeHolder, showId, version]);

  const health = leaseHealth(lease, now);
  const isOwner = Boolean(
    lease && lease.ownerId === ownerId && lease.releasedAt === null && lease.expiresAt > now,
  );
  const holderResponsive = health === 'stale' && holderAlive === true;
  const canTakeOver =
    !isOwner &&
    (health === 'none' || health === 'released' || (health === 'stale' && holderAlive === false));

  const takeOver = useCallback(async () => {
    await claimIfSafe(true);
  }, [claimIfSafe]);

  return {
    ownerId,
    isOwner,
    canTakeOver,
    holderResponsive,
    message,
    takeOver: () => {
      void takeOver();
    },
  };
}

/**
 * 展示端判断控制端是否真的离线。租约过期不等于控制端关掉了：后台标签页
 * 的定时器会被节流。这里同样用存活探测确认，只有联系不上才标记离线。
 */
export function useControllerLiveness(showId: string, lease: Lease | null, now: number): boolean {
  const [alive, setAlive] = useState(true);
  const channelRef = useMutable<LivenessChannel | null>(null);
  const lastProbeRef = useMutable(0);
  const health = leaseHealth(lease, now);

  useEffect(() => {
    const channel = createLivenessChannel(showId);
    channelRef.current = channel;
    return () => {
      channel.close();
      if (channelRef.current === channel) channelRef.current = null;
    };
  }, [channelRef, showId]);

  useEffect(() => {
    if (health === 'active') {
      setAlive(true);
      return;
    }
    if (health === 'none' || health === 'released') {
      setAlive(false);
      return;
    }
    if (Date.now() - lastProbeRef.current < LIVE_PROBE_INTERVAL_MS) return;
    const channel = channelRef.current;
    if (!channel) return;
    lastProbeRef.current = Date.now();
    let cancelled = false;
    void channel.probe(LIVE_PROBE_TIMEOUT_MS).then((ok) => {
      if (!cancelled) setAlive(ok);
    });
    return () => {
      cancelled = true;
    };
  }, [channelRef, health, lastProbeRef, now]);

  return health === 'active' ? true : alive;
}

export interface DisplaySession {
  displayId: string;
  label: string;
  online: boolean;
  delayMs: number;
}

export function useDisplaySession(
  showId: string,
  programId: string,
  presences: DisplayPresence[],
  now: number,
): DisplaySession {
  const [displayId] = useState(randomId);
  const presence = presences.find((p) => p.displayId === displayId) ?? null;

  useEffect(() => {
    registerDisplay(showId, programId, { displayId, label: null });
    const heartbeat = window.setInterval(() => {
      heartbeatDisplay(showId, { displayId, label: null });
    }, DISPLAY_HEARTBEAT_MS);
    const onPageHide = () => leaveDisplay(showId, displayId);
    window.addEventListener('pagehide', onPageHide);
    return () => {
      window.clearInterval(heartbeat);
      window.removeEventListener('pagehide', onPageHide);
      leaveDisplay(showId, displayId);
    };
  }, [displayId, programId, showId]);

  return {
    displayId,
    label: presence?.label ?? '展示屏',
    online: Boolean(presence && presence.expiresAt > now),
    delayMs: readDisplayDelay(showId, displayId),
  };
}

export interface AppliedScreen {
  applied: SceneSnapshot | null;
  pending: SceneSnapshot | null;
}

/**
 * 展示端把已发布画面落到屏幕。
 *
 * 延迟模拟“这一端慢一点”：同一时间只保留一个待落屏计时器，计时到期时
 * 读取最新发布画面再落屏。因此快速连推两步时，慢的一端会跳过中间那步，
 * 最终收敛到最新发布内容，而不是排队播放旧帧。
 * 落屏后回写 ack，控制端据此辨认每个窗口停在哪一步。
 */
export function useAppliedScreen(
  showId: string,
  displayId: string,
  screen: SceneSnapshot | null,
  delayMs: number,
  online: boolean,
): AppliedScreen {
  const [applied, setApplied] = useState<SceneSnapshot | null>(null);
  const [pending, setPending] = useState<SceneSnapshot | null>(null);
  const appliedRef = useMutable<SceneSnapshot | null>(null);
  const latestRef = useMutable<SceneSnapshot | null>(null);
  const timerRef = useMutable<number | null>(null);
  const dueAtRef = useMutable<number | null>(null);
  const delayRef = useMutable(delayMs);
  delayRef.current = delayMs;
  latestRef.current = screen;

  const commit = useCallback(() => {
    timerRef.current = null;
    dueAtRef.current = null;
    const target = latestRef.current;
    if (!target) return;
    const current = appliedRef.current;
    const sameSession = current?.sessionId === target.sessionId;
    if (sameSession && current && current.revision >= target.revision) {
      setPending(null);
      return;
    }
    appliedRef.current = target;
    setApplied(target);
    setPending(null);
    acknowledgeDisplay(showId, displayId, {
      revision: target.revision,
      stepIndex: target.stepIndex,
      stepId: target.stepId,
      stepTitle: target.title,
      publishedAt: target.publishedAt,
      appliedAt: Date.now(),
    });
  }, [displayId, showId]);

  useEffect(() => {
    if (!online || !screen) return;
    const current = appliedRef.current;
    const newerSession = !current || current.sessionId !== screen.sessionId;
    if (!newerSession && current && screen.revision <= current.revision) {
      return;
    }

    setPending(screen);

    const firstFrame = !current || current.sessionId !== screen.sessionId;

    // 首帧（刚打开展示窗口）直接落屏幕，让新窗口立刻接到已发布的那一步；
    // 之后的推送才按模拟延迟等待。
    if (firstFrame || delayRef.current <= 0) {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      dueAtRef.current = null;
      commit();
      return;
    }

    if (timerRef.current === null) {
      const dueAt = dueAtRef.current ?? Date.now() + delayRef.current;
      dueAtRef.current = dueAt;
      timerRef.current = window.setTimeout(commit, Math.max(0, dueAt - Date.now()));
    }

    // 清理只负责取消计时器；下一次 effect 会用保留的 dueAt 重新武装，
    // 所以 StrictMode 的重复执行也不会让待落屏画面丢失。
    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };
  }, [commit, online, screen]);

  useEffect(
    () => () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    },
    [],
  );

  return { applied, pending };
}

export interface ControllerDraftState {
  stepIndex: number;
  setStepIndex: (index: number) => void;
  drafts: Record<string, StepDraft>;
  updateDraft: (stepId: string, patch: Partial<StepDraft>) => void;
  current: StepDraft;
}

function defaultDrafts(programId: string): Record<string, StepDraft> {
  const program = getProgram(programId);
  const drafts: Record<string, StepDraft> = {};
  for (const step of program.steps) {
    drafts[step.id] = { showLegend: step.showLegend, showAnswer: step.showAnswer, legend: step.legend };
  }
  return drafts;
}

/** 控制端的翻页与勾选只改动这里的本地草稿，不会写入共享画面。 */
export function useControllerDrafts(showId: string, programId: string): ControllerDraftState {
  const program = getProgram(programId);
  const [stepIndex, setStepIndexState] = useState(0);
  const [drafts, setDrafts] = useState<Record<string, StepDraft>>(() => ({
    ...defaultDrafts(programId),
    ...loadDraftRecord<StepDraft>(showId),
  }));

  useEffect(() => {
    saveDraftRecord(showId, drafts);
  }, [showId, drafts]);

  const setStepIndex = useCallback(
    (index: number) => {
      setStepIndexState(Math.min(Math.max(index, 0), program.steps.length - 1));
    },
    [program.steps.length],
  );

  const updateDraft = useCallback((stepId: string, patch: Partial<StepDraft>) => {
    setDrafts((current) => ({
      ...current,
      [stepId]: { ...current[stepId], ...patch },
    }));
  }, []);

  const step = getStepByIndex(program, stepIndex);
  const fallback = defaultDrafts(programId)[step.id];
  return {
    stepIndex,
    setStepIndex,
    drafts,
    updateDraft,
    current: drafts[step.id] ?? fallback,
  };
}
