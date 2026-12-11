// 应用入口：冷开只启动摘要工作台。
// 关系图模块通过 GraphLauncher 在首次展开时动态 import，Worker 按需创建、关闭即终止。
// 所有选择/路由状态一律使用 canonical id（见 src/core/identity.ts）。

import './styles.css';
import { perf } from './core/perf';
import { loadSummaryDataset, type SummaryDataset } from './core/data';
import { RecordIndex, queryTokens, searchHaystack } from './core/identity';
import type { ConsoleState, GraphPersistState, ParsedRoute } from './core/state';
import { loadPersisted, savePersisted, validateState } from './core/state';
import { ConsoleStore } from './core/store';
import { HashRouter } from './core/router';
import { SummaryView } from './summary/summary-view';
import type { GraphController, GraphControllerDeps, GraphReadyStats } from './graph/graph-entry';

perf.mark('lineage:boot-start');

const $ = <T extends HTMLElement>(selector: string): T => {
  const el = document.querySelector<T>(selector);
  if (!el) throw new Error(`缺少必需的 DOM 元素：${selector}`);
  return el;
};

const els = {
  app: $<HTMLDivElement>('#app'),
  splash: document.getElementById('boot-splash'),
  input: $<HTMLInputElement>('#filter-input'),
  clearBtn: $<HTMLButtonElement>('#filter-clear'),
  statusSelect: $<HTMLSelectElement>('#status-filter'),
  batchSelect: $<HTMLSelectElement>('#batch-filter'),
  themeToggle: $<HTMLButtonElement>('#theme-toggle'),
  count: $<HTMLElement>('#list-count'),
  filterStatus: $<HTMLElement>('#filter-status'),
  listHost: $<HTMLElement>('#virtual-list-host'),
  detailPane: $<HTMLElement>('#detail-pane'),
  workspace: $<HTMLElement>('#workspace'),
  graphMount: $<HTMLElement>('#graph-mount'),
  toast: $<HTMLDivElement>('#toast'),
};

let toastTimer: ReturnType<typeof setTimeout> | null = null;
function showToast(message: string, duration = 3200): void {
  els.toast.textContent = message;
  els.toast.hidden = false;
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    els.toast.hidden = true;
  }, duration);
}

// ---------------- 图形懒加载启动器 ----------------

class GraphLauncher {
  private controller: GraphController | null = null;
  private token = 0;
  graphStatus: 'closed' | 'loading' | 'ready' | 'error' = 'closed';
  readonly statsHistory: GraphReadyStats[] = [];
  lastStats: GraphReadyStats | null = null;

  constructor(
    private readonly mount: HTMLElement,
    private readonly makeDeps: (initial: GraphPersistState) => GraphControllerDeps,
  ) {}

  async open(initial: GraphPersistState): Promise<void> {
    const token = ++this.token;
    this.destroyController();
    this.graphStatus = 'loading';
    perf.counters.graphOpens++;
    perf.beginGraphPhase();
    try {
      // 动态 import：graph chunk + graph CSS 仅在此时请求/执行
      const mod = await import('./graph/graph-entry');
      // 动态加载期间若已关闭或被更新的打开取代，本次挂载必须放弃
      if (token !== this.token) return;
      const controller = mod.mountGraph(this.mount, this.makeDeps(initial));
      if (token !== this.token) {
        controller.destroy();
        return;
      }
      this.controller = controller;
    } catch (err) {
      if (token !== this.token) return;
      this.graphStatus = 'error';
      showToast(`关系图模块加载失败：${err instanceof Error ? err.message : String(err)}`);
    }
  }

  focus(id: string): void {
    this.controller?.focus(id);
  }

  setTheme(dark: boolean): void {
    this.controller?.setTheme(dark);
  }

  getController(): GraphController | null {
    return this.controller;
  }

  markReady(stats: GraphReadyStats): void {
    this.graphStatus = 'ready';
    this.lastStats = stats;
    this.statsHistory.push(stats);
  }

  close(): void {
    this.token++;
    this.destroyController();
    this.graphStatus = 'closed';
  }

  private destroyController(): void {
    this.controller?.destroy();
    this.controller = null;
  }
}

// ---------------- 启动 ----------------

interface LineageDebugApi {
  ready: boolean;
  readyPromise: Promise<void>;
  dataset: { recordCount: number; traps: SummaryDataset['traps']; duplicateIds: string[]; batchCount: number };
  state: () => Record<string, unknown>;
  perf: () => ReturnType<typeof perf.snapshot>;
  summary: {
    setQuery: (q: string) => void;
    runNow: () => Promise<void>;
    setInputValue: (q: string) => void;
    diagnostics: () => ReturnType<SummaryView['getDiagnostics']>;
    rowCenter: (id: string) => { x: number; y: number } | null;
    scrollToId: (id: string) => boolean;
  };
  countQuery: (q: string) => number;
  graph: {
    open: (id?: string) => void;
    close: () => void;
    focus: (id: string) => void;
    toggleExpansion: (id: string) => void;
    nodeClientPos: (id: string) => { x: number; y: number } | null;
    visibleNodeCount: () => number;
    view: () => unknown;
    statsHistory: () => GraphReadyStats[];
    waitReady: (timeoutMs?: number) => Promise<GraphReadyStats>;
  };
  raceFilterProbe: () => Promise<Record<string, unknown>>;
  raceUiFilterProbe: () => Promise<Record<string, unknown>>;
  identitySnapshot: () => Record<string, unknown>;
}

async function boot(): Promise<void> {
  let dataset: SummaryDataset;
  try {
    dataset = await loadSummaryDataset();
  } catch (err) {
    els.splash?.remove();
    const box = document.createElement('div');
    box.style.cssText = 'padding:40px;font:14px system-ui;color:#b3261e;text-align:center';
    box.textContent = `摘要数据加载失败：${err instanceof Error ? err.message : String(err)}`;
    document.body.appendChild(box);
    throw err;
  }
  const index: RecordIndex = dataset.index;
  const knownBatches = new Set(index.batchIds);

  // 恢复最近有效状态；外部 hash 路由随后覆盖路由字段
  const validation = validateState(loadPersisted(), index, knownBatches);
  const state: ConsoleState = validation.state;
  document.documentElement.dataset.theme = state.theme;

  const store = new ConsoleStore(state);
  const router = new HashRouter();

  // 动作函数先声明，供 SummaryView 与 debug API 共用
  let handleExpand: (id: string) => void = () => {};
  let handleCloseGraph: () => void = () => {};

  const summary = new SummaryView(
    {
      input: els.input,
      clearBtn: els.clearBtn,
      statusSelect: els.statusSelect,
      batchSelect: els.batchSelect,
      countEl: els.count,
      statusEl: els.filterStatus,
      detailEl: els.detailPane,
      listHost: els.listHost,
    },
    {
      dataset,
      onSelect: (id) => handleSummarySelect(id),
      onExpand: (id) => handleExpand(id),
      onToast: showToast,
      onQueryChange: (q) => {
        if (store.state.query === q) return;
        store.patch({ query: q });
        router.replaceMirror(store.state);
      },
    },
  );

  const launcher = new GraphLauncher(els.graphMount, (initial) => ({
    dataset,
    initial,
    onFocusChange: (id) => {
      if (store.state.graph && store.state.graph.focusId === id) return;
      store.patch({
        selectedId: id,
        graph: { ...(store.state.graph as GraphPersistState), focusId: id },
      });
      summary.setSelection(id);
      router.replaceMirror(store.state);
    },
    onViewState: (patch) => {
      store.updateGraph(patch);
      router.replaceMirror(store.state);
    },
    onClose: () => handleCloseGraph(),
    onCrossJump: (id) => handleCrossJump(id),
    onReady: (stats) => launcher.markReady(stats),
    onToast: showToast,
  }));

  function setWorkspaceGraphOpen(open: boolean): void {
    els.workspace.dataset.graphOpen = open ? 'true' : 'false';
  }

  function handleSummarySelect(id: string): void {
    if (!index.has(id)) {
      showToast(`忽略无效标识：${id}`);
      return;
    }
    store.patch({ selectedId: id });
    summary.setSelection(id);
    if (store.state.graphOpen && store.state.graph) {
      // 分栏联动：摘要选中同时把图形焦点切到同一稳定标识
      store.patch({ graph: { ...store.state.graph, focusId: id } });
      router.replaceMirror(store.state);
      launcher.focus(id);
    } else {
      router.replaceMirror(store.state);
    }
  }

  handleExpand = (id: string): void => {
    if (!index.has(id)) {
      showToast(`无法展开：稳定标识不存在 ${id}`);
      return;
    }
    perf.mark('graph:open-start');
    store.patch({ selectedId: id });
    summary.setSelection(id);
    const prev = store.state.graph;
    const graph: GraphPersistState =
      prev && prev.focusId === id
        ? prev
        : { focusId: id, expanded: [], camera: null, hiddenTypes: prev?.hiddenTypes ?? [] };
    store.patch({ graphOpen: true, graph });
    setWorkspaceGraphOpen(true);
    // 走 hash 路由：push 历史，hashchange 统一进入 applyRoute
    router.pushMirror(store.state);
  };

  handleCloseGraph = (): void => {
    const focusId = store.state.graph?.focusId ?? store.state.selectedId;
    store.patch({ graphOpen: false, selectedId: focusId ?? store.state.selectedId });
    setWorkspaceGraphOpen(false);
    launcher.close(); // 立即回收 Worker / RAF / DOM，不等 hashchange
    router.pushMirror(store.state);
    if (store.state.selectedId) summary.setSelection(store.state.selectedId, { scroll: true });
    perf.counters.graphCloses++;
  };

  function handleCrossJump(id: string): void {
    if (!index.has(id)) {
      showToast(`交叉跳转目标不存在：${id}`);
      return;
    }
    store.patch({ selectedId: id, graphOpen: false });
    setWorkspaceGraphOpen(false);
    launcher.close();
    router.pushMirror(store.state);
    summary.setSelection(id, { scroll: true });
    showToast(`已在摘要中定位 ${id}`);
  }

  els.themeToggle.addEventListener('click', () => {
    const next = store.state.theme === 'light' ? 'dark' : 'light';
    document.documentElement.dataset.theme = next;
    store.patch({ theme: next });
    launcher.setTheme(next === 'dark');
  });

  // 状态/批次下拉变化同步到状态与 hash（SummaryView 自己负责触发筛选计算）
  els.statusSelect.addEventListener('change', () => {
    store.patch({ status: els.statusSelect.value as ConsoleState['status'] });
    router.replaceMirror(store.state);
  });
  els.batchSelect.addEventListener('change', () => {
    store.patch({ batch: els.batchSelect.value });
    router.replaceMirror(store.state);
  });

  // ---------- hash 路由应用（首次 + 浏览器前进/后退） ----------

  async function applyRoute(route: ParsedRoute, initial = false): Promise<void> {
    const invalidPath = route.pathId && !index.has(route.pathId) ? route.pathId : null;
    const pathId = invalidPath ? null : route.pathId;

    const criteriaChanged =
      store.state.query !== route.query ||
      store.state.status !== route.status ||
      store.state.batch !== route.batch;
    store.patch({ query: route.query, status: route.status, batch: route.batch });
    summary.syncControls(store.state);
    if (initial || criteriaChanged) {
      await summary.runFilter();
    }

    if (route.mode === 'graph') {
      const focusId = pathId ?? store.state.graph?.focusId ?? store.state.selectedId;
      if (!focusId || !index.has(focusId)) {
        showToast('图形链接缺少有效的稳定标识，已返回摘要');
        store.patch({ graphOpen: false });
        setWorkspaceGraphOpen(false);
        launcher.close();
        summary.setSelection(store.state.selectedId);
        router.replaceMirror(store.state);
        return;
      }
      const graphState: GraphPersistState = {
        focusId,
        expanded: route.expanded.filter((id) => index.has(id)),
        camera: route.camera,
        hiddenTypes: route.hiddenTypes,
      };
      store.patch({ selectedId: focusId, graphOpen: true, graph: graphState });
      summary.setSelection(focusId, { scroll: initial && pathId !== null });
      setWorkspaceGraphOpen(true);
      await launcher.open(graphState);
      if (invalidPath) showToast(`链接中的标识不存在：${invalidPath}，已使用有效记录`);
      return;
    }

    const selectedId = pathId ?? store.state.selectedId;
    store.patch({ graphOpen: false, selectedId: index.has(selectedId) ? selectedId : null });
    setWorkspaceGraphOpen(false);
    launcher.close();
    summary.setSelection(store.state.selectedId, { scroll: pathId !== null });
    if (invalidPath) {
      showToast(`链接中的稳定标识不存在：${invalidPath}，已忽略该直达参数`);
      router.replaceMirror(store.state);
    }
    savePersisted(store.state);
  }

  const currentRoute = router.start((route) => {
    void applyRoute(route);
  });

  for (const rec of validation.recovered.slice(0, 4)) {
    showToast(`已忽略失效的保存状态：${rec}`);
  }

  await applyRoute(currentRoute, true);

  // 先揭示界面，再等两帧让虚拟列表按真实视口完成首屏挂载，然后标记“首次可操作”
  els.splash?.remove();
  els.app.hidden = false;
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  perf.mark('lineage:summary-interactive');

  // ---------- 真实浏览器实测 / 自动化钩子 ----------
  let resolveReady!: () => void;
  const readyPromise = new Promise<void>((resolve) => {
    resolveReady = resolve;
  });

  function countQuery(q: string): number {
    const tokens = queryTokens(q);
    if (tokens.length === 0) return dataset.records.length;
    let n = 0;
    for (const r of dataset.records) {
      const hay = searchHaystack(r).toLowerCase();
      if (tokens.every((t) => hay.includes(t))) n++;
    }
    return n;
  }

  const api: LineageDebugApi = {
    ready: false,
    readyPromise,
    dataset: {
      recordCount: dataset.records.length,
      traps: dataset.traps,
      duplicateIds: index.duplicateIds,
      batchCount: index.batchIds.length,
    },
    state() {
      const s = store.state;
      const ctrl = launcher.getController();
      return {
        hash: window.location.hash,
        routeMode: s.graphOpen ? 'graph' : 'summary',
        selectedId: s.selectedId,
        query: s.query,
        status: s.status,
        batch: s.batch,
        graphOpen: s.graphOpen,
        graphFocusId: s.graph?.focusId ?? null,
        graphStatus: launcher.graphStatus,
        graphExpanded: s.graph?.expanded ?? [],
        graphHiddenTypes: s.graph?.hiddenTypes ?? [],
        detailId: document.querySelector<HTMLElement>('[data-detail-id]')?.dataset.detailId ?? null,
        selectedRowId:
          document.querySelector<HTMLElement>('.sum-row[aria-selected="true"]')?.dataset.recordId ?? null,
        graphFocusNode: ctrl?.getDebugApi().focusId() ?? null,
      };
    },
    perf: () => perf.snapshot(),
    summary: {
      setQuery: (q) => summary.setQueryForProbe(q),
      runNow: () => summary.runFilter(),
      setInputValue: (q) => {
        els.input.value = q;
      },
      diagnostics: () => summary.getDiagnostics(),
      rowCenter: (id) => summary.rowCenter(id),
      scrollToId: (id) => summary.scrollToId(id),
    },
    countQuery,
    graph: {
      open: (id?) => handleExpand(id ?? store.state.selectedId ?? dataset.traps.focus),
      close: () => handleCloseGraph(),
      focus: (id) => launcher.focus(id),
      toggleExpansion: (id) => launcher.getController()?.toggleExpansion(id),
      nodeClientPos: (id) => launcher.getController()?.getDebugApi().nodeClientPos(id) ?? null,
      visibleNodeCount: () => launcher.getController()?.getDebugApi().visibleNodeCount() ?? 0,
      view: () => launcher.getController()?.getDebugApi().view() ?? null,
      statsHistory: () => launcher.statsHistory.map((s) => ({ ...s })),
      waitReady: (timeoutMs = 15000) =>
        new Promise<GraphReadyStats>((resolve, reject) => {
          const t0 = performance.now();
          const timer = setInterval(() => {
            if (launcher.graphStatus === 'ready' && launcher.lastStats) {
              clearInterval(timer);
              resolve(launcher.lastStats);
            } else if (performance.now() - t0 > timeoutMs) {
              clearInterval(timer);
              reject(new Error(`graph ready timeout, status=${launcher.graphStatus}`));
            }
          }, 50);
        }),
    },
    async raceFilterProbe() {
      const queries = ['压力', '温度', '质量', '长度', 'pH', '流量', '扭矩', '三坐标'];
      const pipe = summary.getPipeline();
      const outcomes = await Promise.allSettled(
        queries.map((q) =>
          pipe.run({ query: q, status: 'all', batch: 'all' }).then((r) => ({
            query: q,
            gen: r.gen,
            matched: r.matched,
          })),
        ),
      );
      const fulfilled = outcomes
        .filter((o): o is PromiseFulfilledResult<{ query: string; gen: number; matched: number }> => o.status === 'fulfilled')
        .map((o) => o.value);
      const staleRejections = outcomes.filter((o) => o.status === 'rejected').length;
      return {
        queries,
        fulfilled,
        staleRejections,
        currentGen: pipe.currentGen,
        staleAborts: pipe.staleAborts,
        lastQuery: queries[queries.length - 1],
        lastExpectedMatched: countQuery(queries[queries.length - 1]),
      };
    },
    async raceUiFilterProbe() {
      const queries = ['压力表', 'SPRT', '天平', '卡尺', 'pH计', '流量计', '扭矩', '示波器'];
      for (const q of queries) {
        els.input.value = q;
        void summary.runFilter(); // 不等待：制造真实的重叠异步运行
      }
      await new Promise((r) => setTimeout(r, 700));
      const diag = summary.getDiagnostics();
      return {
        lastQuery: queries[queries.length - 1],
        diagnostics: diag,
        expectedLastMatched: countQuery(queries[queries.length - 1]),
        domRowCount: document.querySelectorAll('.sum-row').length,
        emptyVisible: !document.querySelector<HTMLElement>('.list-empty-overlay')?.hidden,
      };
    },
    identitySnapshot() {
      return {
        ...api.state(),
        detailText: document.querySelector('[data-detail-id]')?.textContent?.trim() ?? null,
        sameNameChips: [...document.querySelectorAll<HTMLElement>('.id-chip[data-id]')].map((c) => c.dataset.id),
      };
    },
  };
  api.ready = true;
  resolveReady();
  (window as unknown as { __LINEAGE__: LineageDebugApi }).__LINEAGE__ = api;
}

boot().catch((err) => {
  console.error('[lineage] boot failed:', err);
});
