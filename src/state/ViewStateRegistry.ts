import type { ArchiveViewState } from '../types';

/** 按 archiveId 保存的阅读状态仓库（模块单例 + sessionStorage）。
 *  关键：状态的键是档案 id 而不是窗格位置，因此：
 *  - 两个窗格各自读写自己的档案状态，绝不共享缩放/滚动变量；
 *  - 关闭窗格只是卸载视图，重开同一档案时原样恢复；
 *  - 路由在“并排 ↔ 单份直达”之间切换导致组件卸载重挂时，位置不丢。 */

const STORAGE_KEY = 'apc.view-states.v1';

function defaultState(): ArchiveViewState {
  return { pageIndex: 0, zoomMode: 'fit', zoom: 1, ratios: {} };
}

class ViewStateRegistry {
  private states = new Map<string, ArchiveViewState>();

  constructor() {
    try {
      const raw = sessionStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as Record<string, ArchiveViewState>;
        for (const [id, state] of Object.entries(parsed)) {
          if (state && typeof state.pageIndex === 'number') this.states.set(id, state);
        }
      }
    } catch {
      /* 隐私模式/存储不可用时退化为内存态 */
    }
  }

  get(archiveId: string): ArchiveViewState {
    let state = this.states.get(archiveId);
    if (!state) {
      state = defaultState();
      this.states.set(archiveId, state);
    }
    return state;
  }

  patch(archiveId: string, patch: Partial<ArchiveViewState>): ArchiveViewState {
    const next = { ...this.get(archiveId), ...patch };
    this.states.set(archiveId, next);
    this.persist();
    return next;
  }

  setPage(archiveId: string, pageIndex: number): ArchiveViewState {
    return this.patch(archiveId, { pageIndex });
  }

  setZoom(archiveId: string, zoomMode: 'fit' | 'fixed', zoom: number): ArchiveViewState {
    return this.patch(archiveId, { zoomMode, zoom });
  }

  setRatio(archiveId: string, pageKey: string, x: number, y: number): void {
    const current = this.get(archiveId);
    const ratios = { ...current.ratios, [pageKey]: { x, y } };
    this.states.set(archiveId, { ...current, ratios });
    this.persist();
  }

  snapshot(): Record<string, ArchiveViewState> {
    return Object.fromEntries(this.states);
  }

  reset(archiveId?: string): void {
    if (archiveId) this.states.delete(archiveId);
    else this.states.clear();
    this.persist();
  }

  private persist(): void {
    try {
      sessionStorage.setItem(STORAGE_KEY, JSON.stringify(Object.fromEntries(this.states)));
    } catch {
      /* 配额/隐私模式忽略 */
    }
  }
}

export const viewStateRegistry = new ViewStateRegistry();
