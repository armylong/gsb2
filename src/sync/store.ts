import type {
  DisplayPresence,
  Lease,
  LeaseHealth,
  SceneSnapshot,
  ShowConfig,
  TakeoverReason,
} from '../domain/types';

export const NS = 'science-show-stage/v1';

const CONFIG_PREFIX = `${NS}:show:`;
const SCREEN_PREFIX = `${NS}:screen:`;
const LEASE_PREFIX = `${NS}:lease:`;
const PRESENCE_PREFIX = `${NS}:presence:`;
const DELAY_PREFIX = `${NS}:delay:`;
const OWNER_COUNTER_PREFIX = `${NS}:owner-counter:`;

export const LEASE_TTL_MS = 6000;
export const LEASE_HEARTBEAT_MS = 1500;
export const DISPLAY_TTL_MS = 6000;
export const DISPLAY_HEARTBEAT_MS = 1500;
export const PRESENCE_RETENTION_MS = 12 * 60 * 60 * 1000;

const LABELS = 'ABCDEFGH';

export interface ClaimResult {
  ok: boolean;
  /** 取得成功时是本次租约；被别人占着时是对方当前租约。 */
  lease: Lease;
  renewed: boolean;
}

export type PublishRejectReason = 'no-lease' | 'not-owner' | 'released' | 'expired';

export interface PublishInput {
  programTitle: string;
  programBadge: string;
  stepId: string;
  stepIndex: number;
  stepCount: number;
  kicker: string;
  title: string;
  body: string;
  illustration: SceneSnapshot['illustration'];
  accent: string;
  showLegend: boolean;
  showAnswer: boolean;
  legend: string;
  answer: string;
}

export type PublishResult =
  | { ok: true; screen: SceneSnapshot }
  | { ok: false; reason: PublishRejectReason; lease: Lease | null };

export interface DisplayRegistration {
  displayId: string;
  label: string | null;
}

export interface DisplayAckInput {
  revision: number;
  stepIndex: number;
  stepId: string;
  stepTitle: string;
  publishedAt: number;
  appliedAt: number;
}

// --------------------------------------------------------------- storage

function storageAvailable(): boolean {
  return typeof window !== 'undefined' && typeof window.localStorage !== 'undefined';
}

function readJson<T>(key: string): T | null {
  if (!storageAvailable()) return null;
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return null;
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

function writeJson(key: string, value: unknown): void {
  if (!storageAvailable()) return;
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // 存储不可用时仍让内存里的这次演示继续跑。
  }
  notify();
}

function removeKey(key: string): void {
  if (!storageAvailable()) return;
  try {
    window.localStorage.removeItem(key);
  } catch {
    // ignore
  }
  notify();
}

// --------------------------------------------------------------- listeners

let version = 0;
const listeners = new Set<() => void>();

export function subscribeShowStore(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getStoreVersion(): number {
  return version;
}

function notify(): void {
  version += 1;
  for (const listener of [...listeners]) listener();
}

if (typeof window !== 'undefined') {
  window.addEventListener('storage', (event) => {
    if (event.key === null || event.key.startsWith(NS)) notify();
  });
}

// --------------------------------------------------------------- show config

export function readConfig(showId: string): ShowConfig | null {
  const config = readJson<ShowConfig>(`${CONFIG_PREFIX}${showId}`);
  if (
    !config ||
    typeof config.showId !== 'string' ||
    typeof config.programId !== 'string' ||
    typeof config.sessionId !== 'string'
  ) {
    return null;
  }
  return config;
}

export function listConfigs(): ShowConfig[] {
  if (!storageAvailable()) return [];
  const configs: ShowConfig[] = [];
  try {
    for (let i = 0; i < window.localStorage.length; i += 1) {
      const key = window.localStorage.key(i);
      if (!key || !key.startsWith(CONFIG_PREFIX)) continue;
      const config = readConfig(key.slice(CONFIG_PREFIX.length));
      if (config) configs.push(config);
    }
  } catch {
    return configs;
  }
  return configs;
}

function newSessionId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export function ensureShow(showId: string, programId: string, now = Date.now()): ShowConfig {
  const existing = readConfig(showId);
  if (existing) return existing;
  const config: ShowConfig = { showId, programId, updatedAt: now, sessionId: newSessionId() };
  writeJson(`${CONFIG_PREFIX}${showId}`, config);
  return config;
}

/** 只清空指定的这一场（画面、租约、展示端记录），其他场次的数据一动不动。 */
export function resetShow(showId: string, programId: string, now = Date.now()): ShowConfig {
  if (storageAvailable()) {
    const keys: string[] = [];
    try {
      for (let i = 0; i < window.localStorage.length; i += 1) {
        const key = window.localStorage.key(i);
        if (!key) continue;
        if (
          key === `${CONFIG_PREFIX}${showId}` ||
          key === `${SCREEN_PREFIX}${showId}` ||
          key === `${LEASE_PREFIX}${showId}` ||
          key.startsWith(`${PRESENCE_PREFIX}${showId}:`) ||
          key.startsWith(`${DELAY_PREFIX}${showId}:`) ||
          key === `${OWNER_COUNTER_PREFIX}${showId}`
        ) {
          keys.push(key);
        }
      }
    } catch {
      // ignore
    }
    for (const key of keys) {
      try {
        window.localStorage.removeItem(key);
      } catch {
        // ignore
      }
    }
  }
  const config: ShowConfig = { showId, programId, updatedAt: now, sessionId: newSessionId() };
  writeJson(`${CONFIG_PREFIX}${showId}`, config);
  return config;
}

// --------------------------------------------------------------- screen

const screenCache = new Map<string, { raw: string | null; value: SceneSnapshot | null }>();

/**
 * 读取已发布画面。返回对象在内容不变时保持同一个引用，
 * 避免每秒的时钟刷新把展示端的落屏 effect 反复重跑。
 */
export function readScreen(showId: string, sessionId?: string): SceneSnapshot | null {
  if (!storageAvailable()) return null;
  let raw: string | null = null;
  try {
    raw = window.localStorage.getItem(`${SCREEN_PREFIX}${showId}`);
  } catch {
    return null;
  }
  const cached = screenCache.get(showId);
  if (cached && cached.raw === raw) {
    const value = cached.value;
    if (sessionId && value && value.sessionId !== sessionId) return null;
    return value;
  }
  let value: SceneSnapshot | null = null;
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as SceneSnapshot;
      if (parsed && typeof parsed.revision === 'number') value = parsed;
    } catch {
      value = null;
    }
  }
  screenCache.set(showId, { raw, value });
  if (sessionId && value && value.sessionId !== sessionId) return null;
  return value;
}

// --------------------------------------------------------------- lease

export function readLease(showId: string): Lease | null {
  const lease = readJson<Lease>(`${LEASE_PREFIX}${showId}`);
  if (!lease || typeof lease.ownerId !== 'string' || typeof lease.epoch !== 'number') {
    return null;
  }
  return lease;
}

export function leaseHealth(lease: Lease | null, now: number): LeaseHealth {
  if (!lease) return 'none';
  if (lease.releasedAt !== null) return 'released';
  if (lease.expiresAt <= now) return 'stale';
  return 'active';
}

export function expiryState(lease: Lease, now: number): string {
  if (lease.releasedAt !== null) return `已于 ${new Date(lease.releasedAt).toLocaleTimeString('zh-CN', { hour12: false })} 释放`;
  if (lease.expiresAt <= now) return '租约已过期';
  return `有效，约 ${Math.ceil((lease.expiresAt - now) / 1000)} 秒后需心跳`;
}

export function leaseHealthLabel(health: LeaseHealth): string {
  switch (health) {
    case 'none':
      return '无人控制';
    case 'active':
      return '在线';
    case 'released':
      return '已释放';
    case 'stale':
      return '心跳超时';
  }
}

export function takeoverReasonLabel(reason: TakeoverReason): string {
  switch (reason) {
    case 'initial':
      return '首次取得';
    case 'released':
      return '原窗口已释放';
    case 'stale-lease':
      return '心跳超时接管';
  }
}

function takeoverBasis(reason: TakeoverReason, previousLabel: string | null, sameOwner: boolean): string {
  if (reason === 'initial') return '首次取得本场控制权';
  if (reason === 'released') {
    return sameOwner
      ? '本控制窗口重新连接，旧租约已释放'
      : `原控制窗口「${previousLabel ?? '未知'}」已关闭并释放控制权`;
  }
  return sameOwner
    ? `本控制窗口超过 ${LEASE_TTL_MS / 1000} 秒没有心跳，刷新了租约`
    : `原控制窗口「${previousLabel ?? '未知'}」超过 ${LEASE_TTL_MS / 1000} 秒没有心跳，租约已过期`;
}

function nextOwnerLabel(showId: string): string {
  const key = `${OWNER_COUNTER_PREFIX}${showId}`;
  const current = readJson<number>(key);
  const index = typeof current === 'number' && Number.isFinite(current) ? current : 0;
  if (storageAvailable()) {
    try {
      window.localStorage.setItem(key, JSON.stringify(index + 1));
    } catch {
      // ignore
    }
  }
  return `控制端 ${LABELS[index % LABELS.length]}`;
}

const ownerLabelKey = (showId: string, ownerId: string) =>
  `science-show-stage:owner-label:${showId}:${ownerId}`;

/** 同一个页面反复取得控制权时沿用原来的名字，方便对照接管记录。 */
export function rememberedOwnerLabel(showId: string, ownerId: string): string | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.sessionStorage.getItem(ownerLabelKey(showId, ownerId));
  } catch {
    return null;
  }
}

function rememberOwnerLabel(showId: string, ownerId: string, label: string): void {
  if (typeof window === 'undefined') return;
  try {
    window.sessionStorage.setItem(ownerLabelKey(showId, ownerId), label);
  } catch {
    // ignore
  }
}

/**
 * 取得或续租控制权。
 * - 租约有效且属于自己：续租；
 * - 租约有效但属于别人：返回 ok:false，不写存储；
 * - 租约缺失 / 已释放 / 已过期：epoch + 1 接管，并记录接管依据。
 */
export function claimLease(showId: string, ownerId: string, now = Date.now()): ClaimResult {
  const lease = readLease(showId);
  const health = leaseHealth(lease, now);

  if (lease && health === 'active') {
    if (lease.ownerId === ownerId) {
      const renewed: Lease = { ...lease, heartbeatAt: now, expiresAt: now + LEASE_TTL_MS };
      writeJson(`${LEASE_PREFIX}${showId}`, renewed);
      return { ok: true, lease: renewed, renewed: true };
    }
    return { ok: false, lease, renewed: false };
  }

  const screen = readScreen(showId);
  const epoch = (lease?.epoch ?? 0) + 1;
  const reason: TakeoverReason =
    lease === null ? 'initial' : health === 'released' ? 'released' : 'stale-lease';
  const previousOwnerLabel = lease?.ownerLabel ?? null;
  const ownerLabel = rememberedOwnerLabel(showId, ownerId) ?? nextOwnerLabel(showId);
  rememberOwnerLabel(showId, ownerId, ownerLabel);
  const nextLease: Lease = {
    ownerId,
    ownerLabel,
    epoch,
    acquiredAt: now,
    heartbeatAt: now,
    expiresAt: now + LEASE_TTL_MS,
    releasedAt: null,
    takeover: {
      at: now,
      reason,
      basis: takeoverBasis(reason, previousOwnerLabel, lease?.ownerId === ownerId),
      previousOwnerId: lease?.ownerId ?? null,
      previousOwnerLabel,
      previousEpoch: lease?.epoch ?? null,
      screenRevision: screen?.revision ?? null,
      screenStepIndex: screen?.stepIndex ?? null,
    },
  };
  writeJson(`${LEASE_PREFIX}${showId}`, nextLease);
  return { ok: true, lease: nextLease, renewed: false };
}

export function heartbeatLease(showId: string, ownerId: string, now = Date.now()): boolean {
  const lease = readLease(showId);
  if (!lease || lease.ownerId !== ownerId || lease.releasedAt !== null) return false;
  writeJson(`${LEASE_PREFIX}${showId}`, { ...lease, heartbeatAt: now, expiresAt: now + LEASE_TTL_MS });
  return true;
}

export function releaseLease(showId: string, ownerId: string, now = Date.now()): boolean {
  const lease = readLease(showId);
  if (!lease || lease.ownerId !== ownerId || lease.releasedAt !== null) return false;
  writeJson(`${LEASE_PREFIX}${showId}`, {
    ...lease,
    releasedAt: now,
    heartbeatAt: now,
    expiresAt: now,
  });
  return true;
}

// --------------------------------------------------------------- publish

/**
 * 发布一帧画面。只有当前租约持有人可以发布；发布动作本身会续租。
 * 发布是唯一会改写展示画面的入口，控制端的翻页/预览不会调用这里。
 */
export function publishScene(
  showId: string,
  ownerId: string,
  input: PublishInput,
  now = Date.now(),
): PublishResult {
  const lease = readLease(showId);
  if (!lease) return { ok: false, reason: 'no-lease', lease };
  if (lease.ownerId !== ownerId) return { ok: false, reason: 'not-owner', lease };
  if (lease.releasedAt !== null) return { ok: false, reason: 'released', lease };
  if (lease.expiresAt <= now) return { ok: false, reason: 'expired', lease };

  const config = readConfig(showId);
  if (!config) return { ok: false, reason: 'no-lease', lease };

  const previous = readScreen(showId);
  const direction: SceneSnapshot['direction'] = !previous
    ? 'forward'
    : previous.stepId === input.stepId
      ? 'same'
      : input.stepIndex < previous.stepIndex
        ? 'backward'
        : 'forward';

  const screen: SceneSnapshot = {
    ...input,
    showId,
    sessionId: config.sessionId,
    programId: config.programId,
    revision: (previous?.revision ?? 0) + 1,
    publishedAt: now,
    publishedBy: {
      ownerId,
      ownerLabel: lease.ownerLabel,
      leaseEpoch: lease.epoch,
    },
    direction,
  };
  writeJson(`${SCREEN_PREFIX}${showId}`, screen);
  writeJson(`${LEASE_PREFIX}${showId}`, {
    ...lease,
    heartbeatAt: now,
    expiresAt: now + LEASE_TTL_MS,
  });
  writeJson(`${CONFIG_PREFIX}${showId}`, { ...config, updatedAt: now });
  return { ok: true, screen };
}

// --------------------------------------------------------------- displays

function presenceKey(showId: string, displayId: string): string {
  return `${PRESENCE_PREFIX}${showId}:${displayId}`;
}

function delayKey(showId: string, displayId: string): string {
  return `${DELAY_PREFIX}${showId}:${displayId}`;
}

export function readPresences(showId: string): DisplayPresence[] {
  if (!storageAvailable()) return [];
  const prefix = `${PRESENCE_PREFIX}${showId}:`;
  const presences: DisplayPresence[] = [];
  try {
    for (let i = 0; i < window.localStorage.length; i += 1) {
      const key = window.localStorage.key(i);
      if (!key || !key.startsWith(prefix)) continue;
      const presence = readJson<DisplayPresence>(key);
      if (presence && typeof presence.displayId === 'string' && typeof presence.label === 'string') {
        presences.push(presence);
      }
    }
  } catch {
    return presences;
  }
  return presences.sort((a, b) => a.label.localeCompare(b.label, 'zh-CN'));
}

export function retainedPresences(presences: DisplayPresence[], now: number): DisplayPresence[] {
  return presences.filter((presence) => now - presence.heartbeatAt < PRESENCE_RETENTION_MS);
}

export function displayOnline(presence: DisplayPresence, now: number): boolean {
  return presence.expiresAt > now;
}

function pickDisplayLabel(presences: DisplayPresence[], now: number): string {
  const online = new Set(presences.filter((p) => p.expiresAt > now).map((p) => p.label));
  for (let i = 0; i < LABELS.length; i += 1) {
    const label = `展示屏 ${LABELS[i]}`;
    if (!online.has(label)) return label;
  }
  const all = new Set(presences.map((p) => p.label));
  for (let i = 0; i < LABELS.length; i += 1) {
    const label = `展示屏 ${LABELS[i]}`;
    if (!all.has(label)) return label;
  }
  return `展示屏 ${presences.length + 1}`;
}

/** 回收同标签的离线旧记录，避免控制端列表里出现两个「展示屏 A」。 */
function pruneOfflineWithLabel(
  showId: string,
  presences: DisplayPresence[],
  displayId: string,
  label: string,
  now: number,
): void {
  for (const presence of presences) {
    if (presence.displayId === displayId) continue;
    if (presence.label !== label) continue;
    if (presence.expiresAt > now) continue;
    removeKey(presenceKey(showId, presence.displayId));
    removeKey(delayKey(showId, presence.displayId));
  }
}

function writePresence(showId: string, presence: DisplayPresence): void {
  writeJson(presenceKey(showId, presence.displayId), presence);
}

function upsertPresence(showId: string, display: DisplayRegistration, now: number): DisplayPresence {
  const presences = retainedPresences(readPresences(showId), now);
  const previous = presences.find((p) => p.displayId === display.displayId) ?? null;
  const label = display.label ?? previous?.label ?? pickDisplayLabel(presences, now);
  if (!previous) pruneOfflineWithLabel(showId, presences, display.displayId, label, now);
  const presence: DisplayPresence = {
    displayId: display.displayId,
    label,
    connectedAt: previous?.connectedAt ?? now,
    heartbeatAt: now,
    expiresAt: now + DISPLAY_TTL_MS,
    lagMs: previous?.lagMs ?? 0,
    simulatedDelayMs: previous?.simulatedDelayMs ?? 0,
    ack: previous?.ack ?? null,
  };
  writePresence(showId, presence);
  return presence;
}

export function registerDisplay(
  showId: string,
  programId: string,
  display: DisplayRegistration,
  now = Date.now(),
): DisplayPresence {
  ensureShow(showId, programId, now);
  return upsertPresence(showId, display, now);
}

export function heartbeatDisplay(
  showId: string,
  display: DisplayRegistration,
  now = Date.now(),
): DisplayPresence {
  return upsertPresence(showId, display, now);
}

export function leaveDisplay(showId: string, displayId: string, now = Date.now()): void {
  const presence = readJson<DisplayPresence>(presenceKey(showId, displayId));
  if (!presence) return;
  writePresence(showId, { ...presence, heartbeatAt: now, expiresAt: now });
}

export function acknowledgeDisplay(
  showId: string,
  displayId: string,
  ack: DisplayAckInput,
  now = Date.now(),
): void {
  const presences = retainedPresences(readPresences(showId), now);
  const previous = presences.find((p) => p.displayId === displayId) ?? null;
  if (previous?.ack && ack.revision < previous.ack.revision) return;
  const label = previous?.label ?? pickDisplayLabel(presences, now);
  if (!previous) pruneOfflineWithLabel(showId, presences, displayId, label, now);
  writePresence(showId, {
    displayId,
    label,
    connectedAt: previous?.connectedAt ?? now,
    heartbeatAt: now,
    expiresAt: now + DISPLAY_TTL_MS,
    lagMs: Math.max(0, ack.appliedAt - ack.publishedAt),
    simulatedDelayMs: previous?.simulatedDelayMs ?? 0,
    ack: {
      revision: ack.revision,
      stepIndex: ack.stepIndex,
      stepId: ack.stepId,
      stepTitle: ack.stepTitle,
      appliedAt: ack.appliedAt,
      publishedAt: ack.publishedAt,
    },
  });
}

export function readDisplayDelay(showId: string, displayId: string): number {
  const value = readJson<number>(delayKey(showId, displayId));
  return typeof value === 'number' && Number.isFinite(value) ? Math.max(0, value) : 0;
}

export function setDisplayDelay(showId: string, displayId: string, delayMs: number, now = Date.now()): void {
  const clamped = Math.max(0, Math.min(15000, Math.round(delayMs)));
  writeJson(delayKey(showId, displayId), clamped);
  const presence = readJson<DisplayPresence>(presenceKey(showId, displayId));
  if (presence) {
    writePresence(showId, { ...presence, simulatedDelayMs: clamped, heartbeatAt: now, expiresAt: now + DISPLAY_TTL_MS });
  }
}

// --------------------------------------------------------------- drafts

/** 控制端草稿只存本窗口的 sessionStorage，预览动作不会写入共享画面。 */
export function loadDraftRecord<T>(showId: string): Record<string, T> {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.sessionStorage.getItem(`science-show-stage:drafts:${showId}`);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, T>;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

export function saveDraftRecord(showId: string, drafts: Record<string, unknown>): void {
  if (typeof window === 'undefined') return;
  try {
    window.sessionStorage.setItem(`science-show-stage:drafts:${showId}`, JSON.stringify(drafts));
  } catch {
    // sessionStorage 只是顺手的便利；不写入也不影响本次演示。
  }
}
