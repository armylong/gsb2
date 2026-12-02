import { createContext, useContext, useEffect, useState } from 'react';
import type { LoadManager } from './loadManager';
import type { MockNetwork } from './mock/network';
import type { BatchId } from './data';

export type ScenarioId = 'deterministic' | 'jitter';

export interface GalleryContextValue {
  manager: LoadManager;
  network: MockNetwork;
  batchId: BatchId;
  scenarioId: ScenarioId;
  concurrency: number;
  dataSaver: boolean;
  /** 对照模式重跑一次时自增，驱动所有组件重新 acquire */
  runId: number;
  /** 资源目录刷新（改名条目切新名）时自增，驱动组件按新资源名重新 acquire */
  manifestVersion: number;
  openDetail: (cardId: string) => void;
  closeDetail: () => void;
  detailCardId: string | null;
}

export const GalleryContext = createContext<GalleryContextValue | null>(null);

export function useGallery(): GalleryContextValue {
  const ctx = useContext(GalleryContext);
  if (!ctx) throw new Error('useGallery 必须在 GalleryContext.Provider 内使用');
  return ctx;
}

/** 订阅 manager 的每次状态变化并强制重渲染 */
export function useManagerVersion(manager: LoadManager): number {
  const [n, setN] = useState(0);
  useEffect(() => manager.subscribe(() => setN((v) => v + 1)), [manager]);
  return n;
}
