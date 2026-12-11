// 轻量状态仓库：单一 ConsoleState，变更后持久化到 localStorage 并通知订阅者。
// hash 同步由 App 编排（Router 只负责编解码与 history 操作），避免循环依赖。

import { ConsoleState, GraphPersistState, savePersisted } from './state';

export type StoreListener = (state: ConsoleState) => void;

export class ConsoleStore {
  private listeners = new Set<StoreListener>();
  state: ConsoleState;

  constructor(initial: ConsoleState) {
    this.state = initial;
  }

  subscribe(fn: StoreListener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /** 浅合并补丁；graph 子状态请用 updateGraph */
  patch(patch: Partial<ConsoleState>, persist = true): void {
    this.state = { ...this.state, ...patch };
    if (persist) savePersisted(this.state);
    this.listeners.forEach((fn) => fn(this.state));
  }

  updateGraph(patch: Partial<GraphPersistState>, persist = true): void {
    const base: GraphPersistState = this.state.graph ?? {
      focusId: this.state.selectedId ?? '',
      expanded: [],
      camera: null,
      hiddenTypes: [],
    };
    const graph: GraphPersistState = { ...base, ...patch };
    this.patch({ graph }, persist);
  }

  replace(state: ConsoleState, persist = true): void {
    this.state = state;
    if (persist) savePersisted(state);
    this.listeners.forEach((fn) => fn(state));
  }
}
