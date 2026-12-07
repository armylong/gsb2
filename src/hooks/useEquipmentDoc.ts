import { useEffect } from 'react';
import { CacheEntry, revalidate, useDocState, view } from '../store/docStore';

export interface EquipmentDocResult {
  entry: CacheEntry | undefined;
  online: boolean;
  updateAvailable: boolean;
}

// 目录行、小卡片、正文页都用这个钩子取同一份说明：
// 挂载即触发一次检查（在途请求会被去重共享），组件卸载不取消请求。
export function useEquipmentDoc(id: string): EquipmentDocResult {
  const state = useDocState();

  useEffect(() => {
    view(id);
  }, [id]);

  const entry = state.entries[id];
  return {
    entry,
    online: state.online,
    updateAvailable: !!entry && entry.latest.version > entry.shown.version,
  };
}

// 只订阅数据、不触发检查（用于检查台等被动展示处）
export function useEquipmentEntry(id: string): CacheEntry | undefined {
  return useDocState().entries[id];
}

export { revalidate };
