/**
 * 舞台注册表 + 列剖面存储。
 *
 * - StageRegistry：每个对比栏（`${example}:${side}`）与设置探针（`system:probe`）
 *   注册一个 StageHandle；同步工具条和演示脚本通过它向两栏派发同一意图，
 *   就绪矩阵通过它读取每栏的 busy / 落点状态。
 * - RigProfileStore：每个对比栏的动效剖面（默认左 full / 右 reduced），
 *   列头的小开关与脚本都可以中途改它，用于在真实例子上验证中途切换落点。
 */

import { useSyncExternalStore } from 'react';
import type { ExampleId, MotionProfile, StageSide } from '../engine/timing';

export interface StageStatus {
  busy: boolean;
  /** 简短阶段描述，如「切换中 → 数据」 */
  phase: string;
  /** 最近一次确定落点，如「视图：数据」「展开 1/4」「提示展示中」 */
  landing: string;
  token: number;
}

export interface StageHandle<A = unknown> {
  id: string;
  dispatch: (action: A) => void;
  reset: () => void;
  getStatus: () => StageStatus;
}

const IDLE_STATUS: StageStatus = {
  busy: false,
  phase: '就绪',
  landing: '初始状态',
  token: 0,
};

class StageRegistry {
  private handles = new Map<string, StageHandle>();
  private statuses = new Map<string, StageStatus>();
  private listeners = new Set<() => void>();
  version = 0;

  register(handle: StageHandle): () => void {
    this.handles.set(handle.id, handle);
    this.statuses.set(handle.id, handle.getStatus());
    this.bump();
    return () => {
      this.handles.delete(handle.id);
      this.statuses.delete(handle.id);
      this.bump();
    };
  }

  setStatus(id: string, status: StageStatus): void {
    this.statuses.set(id, status);
    this.bump();
  }

  getStatus(id: string): StageStatus {
    return this.statuses.get(id) ?? IDLE_STATUS;
  }

  dispatch(id: string, action: unknown): void {
    this.handles.get(id)?.dispatch(action);
  }

  resetAll(): void {
    for (const handle of this.handles.values()) handle.reset();
  }

  subscribe = (cb: () => void): (() => void) => {
    this.listeners.add(cb);
    return () => {
      this.listeners.delete(cb);
    };
  };

  private bump(): void {
    this.version += 1;
    for (const cb of this.listeners) cb();
  }
}

export const stageRegistry = new StageRegistry();

export function useRegistryVersion(): number {
  return useSyncExternalStore(stageRegistry.subscribe, () => stageRegistry.version);
}

export function useStageStatus(id: string): StageStatus {
  useRegistryVersion();
  return stageRegistry.getStatus(id);
}

export function stageId(example: ExampleId, side: StageSide): string {
  return `${example}:${side}`;
}

/** 向某例子的两栏派发同一动作（同步对照触发） */
export function dispatchPair(example: ExampleId, action: unknown): void {
  stageRegistry.dispatch(stageId(example, 'full'), action);
  stageRegistry.dispatch(stageId(example, 'reduced'), action);
}

/** 等待某例子两栏的过渡都结束（脚本自动播放用；带超时兜底） */
export function waitPairIdle(example: ExampleId, timeoutMs = 2500): Promise<void> {
  const ids = [stageId(example, 'full'), stageId(example, 'reduced')];
  const start = Date.now();
  return new Promise((resolve) => {
    const tick = () => {
      const busy = ids.some((id) => stageRegistry.getStatus(id).busy);
      if (!busy || Date.now() - start > timeoutMs) {
        resolve();
        return;
      }
      setTimeout(tick, 20);
    };
    setTimeout(tick, 30);
  });
}

export function waitStageIdle(id: string, timeoutMs = 2500): Promise<void> {
  const start = Date.now();
  return new Promise((resolve) => {
    const tick = () => {
      if (!stageRegistry.getStatus(id).busy || Date.now() - start > timeoutMs) {
        resolve();
        return;
      }
      setTimeout(tick, 20);
    };
    setTimeout(tick, 30);
  });
}

// ---- 列剖面（每栏可独立切换，默认形成 full/reduced 对照） ----

type ProfileKey = `${ExampleId}:${StageSide}`;

class RigProfileStore {
  private profiles = new Map<ProfileKey, MotionProfile>();
  private listeners = new Set<() => void>();
  version = 0;

  constructor() {
    const examples: ExampleId[] = ['views', 'expand', 'toast'];
    for (const ex of examples) {
      this.profiles.set(`${ex}:full`, 'full');
      this.profiles.set(`${ex}:reduced`, 'reduced');
    }
  }

  get(example: ExampleId, side: StageSide): MotionProfile {
    return this.profiles.get(`${example}:${side}`) ?? (side === 'full' ? 'full' : 'reduced');
  }

  set(example: ExampleId, side: StageSide, profile: MotionProfile): void {
    const key: ProfileKey = `${example}:${side}`;
    if (this.profiles.get(key) === profile) return;
    this.profiles.set(key, profile);
    this.version += 1;
    for (const cb of this.listeners) cb();
  }

  resetDefaults(): void {
    for (const ex of ['views', 'expand', 'toast'] as ExampleId[]) {
      this.profiles.set(`${ex}:full`, 'full');
      this.profiles.set(`${ex}:reduced`, 'reduced');
    }
    this.version += 1;
    for (const cb of this.listeners) cb();
  }

  subscribe = (cb: () => void): (() => void) => {
    this.listeners.add(cb);
    return () => {
      this.listeners.delete(cb);
    };
  };
}

export const rigProfiles = new RigProfileStore();

export function useRigProfile(example: ExampleId, side: StageSide): MotionProfile {
  useSyncExternalStore(rigProfiles.subscribe, () => rigProfiles.version);
  return rigProfiles.get(example, side);
}
