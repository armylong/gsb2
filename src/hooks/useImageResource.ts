import { useEffect } from 'react';
import { useGallery } from '../context';
import type { LoadManager, CachedResource } from '../loadManager';
import type { LoadContext, Quality } from '../types';

export interface ImageResource {
  slot: ReturnType<LoadManager['getSlot']>;
  data: CachedResource | null;
  retry: () => void;
}

/**
 * 组件级图片资源 hook（holder 生命周期的唯一管理者）：
 * - active 时先注册 holder 再 acquire；inactive / 卸载 / 批次切换 / 对照重跑时释放
 * - 多个持有者（网格 + 详情）同时存在时，任一方释放都不会取消请求
 * - 省流模式下高清不 acquire
 */
export function useImageResource(
  cardId: string,
  quality: Quality,
  context: LoadContext,
  active: boolean,
  holder: string,
  reason: string,
): ImageResource {
  const { manager, batchId, runId, manifestVersion } = useGallery();

  const blockedByDataSaver = quality === 'high' && manager.isDataSaver();
  const effectiveActive = active && !blockedByDataSaver;

  useEffect(() => {
    if (!effectiveActive) return;
    const key = `${cardId}:${quality}`;
    const release = manager.registerHolder(holder, [key]);
    manager.acquire({ cardId, batchId, quality, context, reason, holder });
    return release;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [effectiveActive, cardId, quality, context, holder, reason, batchId, runId, manifestVersion, manager]);

  const slot = manager.getSlot(cardId, quality);
  const name = manager.resourceNameFor(cardId, quality);
  const data = name ? manager.getCache(cardId, batchId, quality, name) ?? null : null;

  return {
    slot,
    data,
    retry: () => manager.retry(cardId, quality, context, holder),
  };
}
