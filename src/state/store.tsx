import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { CORNER_SAMPLE, SAMPLES, getSample } from '../core/samples';
import { countSample } from '../core/engine';
import { buildCompare, type CompareModel } from '../core/diff';
import type {
  CellKey,
  Convention,
  GridConfig,
  Snapshot,
} from '../core/types';

export type ViewTab = 'workbench' | 'compare';
export type SideTab = 'cell' | 'table' | 'points';
export type ToolMode = 'navigate' | 'exclude';
export type ThemeMode = 'light' | 'dark';

const STORAGE_KEY = 'dot-grid-review-v1';

interface PersistedShape {
  sampleId: string;
  convention: Convention;
  theme: ThemeMode;
  gridBySample: Record<string, GridConfig>;
  excludedBySample: Record<string, CellKey[]>;
  snapshotA: Snapshot | null;
}

interface StoreValue {
  // 状态
  sampleId: string;
  convention: Convention;
  theme: ThemeMode;
  tab: ViewTab;
  sideTab: SideTab;
  tool: ToolMode;
  grid: GridConfig;
  excluded: Set<CellKey>;
  selectedKey: CellKey | null;
  selectedPointId: string | null;
  focusPointId: string | null;
  focusNonce: number;
  compareKey: CellKey | null;
  snapshotA: Snapshot | null;
  showAllIds: boolean;
  toast: string | null;
  // 派生
  sample: (typeof SAMPLES)[number];
  result: ReturnType<typeof countSample>;
  resultA: ReturnType<typeof countSample> | null;
  compare: CompareModel | null;
  // 动作
  setTab: (t: ViewTab) => void;
  setSideTab: (t: SideTab) => void;
  setTool: (t: ToolMode) => void;
  setTheme: (t: ThemeMode) => void;
  toggleTheme: () => void;
  setSampleId: (id: string) => void;
  patchGrid: (patch: Partial<GridConfig>) => void;
  resetGrid: () => void;
  setConvention: (c: Convention) => void;
  toggleExcluded: (key: CellKey) => void;
  setExcludedKeys: (keys: Iterable<CellKey>, value: boolean) => void;
  clearExcluded: () => void;
  selectCell: (key: CellKey | null, opts?: { switchTab?: boolean }) => void;
  selectPoint: (id: string | null) => void;
  locatePoint: (id: string) => void;
  setCompareKey: (key: CellKey | null) => void;
  pinCurrentAsA: (label?: string) => void;
  clearSnapshotA: () => void;
  loadDemoCompare: () => void;
  setShowAllIds: (v: boolean) => void;
  notify: (msg: string) => void;
}

const StoreContext = createContext<StoreValue | null>(null);

function defaultTheme(): ThemeMode {
  if (typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: dark)').matches) {
    return 'dark';
  }
  return 'light';
}

function loadPersisted(): Partial<PersistedShape> {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Partial<PersistedShape>;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

export function ReviewProvider({ children }: { children: ReactNode }) {
  const persisted = useRef<Partial<PersistedShape>>(loadPersisted());

  const [sampleId, setSampleIdState] = useState<string>(
    persisted.current.sampleId && SAMPLES.some((s) => s.id === persisted.current.sampleId)
      ? persisted.current.sampleId
      : SAMPLES[0].id,
  );
  const [convention, setConvention] = useState<Convention>(
    persisted.current.convention === 'whole' ? 'whole' : 'center',
  );
  const [theme, setThemeState] = useState<ThemeMode>(persisted.current.theme ?? defaultTheme());
  const [gridBySample, setGridBySample] = useState<Record<string, GridConfig>>(
    persisted.current.gridBySample ?? {},
  );
  const [excludedBySample, setExcludedBySample] = useState<Record<string, CellKey[]>>(
    persisted.current.excludedBySample ?? {},
  );
  const [snapshotA, setSnapshotA] = useState<Snapshot | null>(persisted.current.snapshotA ?? null);

  const [tab, setTab] = useState<ViewTab>('workbench');
  const [sideTab, setSideTab] = useState<SideTab>('cell');
  const [tool, setTool] = useState<ToolMode>('navigate');
  const [compareKey, setCompareKey] = useState<CellKey | null>(null);
  const [showAllIds, setShowAllIds] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const toastTimer = useRef<number | null>(null);

  const initialSample = getSample(
    persisted.current.sampleId && SAMPLES.some((s) => s.id === persisted.current.sampleId)
      ? persisted.current.sampleId
      : SAMPLES[0].id,
  );
  const [selectedKey, setSelectedKey] = useState<CellKey | null>(initialSample.spotlightCell ?? null);
  const [selectedPointId, setSelectedPointId] = useState<string | null>(null);
  const [focusPointId, setFocusPointId] = useState<string | null>(null);
  const [focusNonce, setFocusNonce] = useState(0);

  const sample = getSample(sampleId);
  const grid = gridBySample[sampleId] ?? sample.defaultGrid;
  const excluded = useMemo<Set<CellKey>>(
    () => new Set(excludedBySample[sampleId] ?? []),
    [excludedBySample, sampleId],
  );

  const result = useMemo(
    () => countSample(sample, grid, convention, excluded),
    [sample, grid, convention, excluded],
  );

  const resultA = useMemo(() => {
    if (!snapshotA) return null;
    const sampleA = getSample(snapshotA.sampleId);
    return countSample(sampleA, snapshotA.grid, snapshotA.convention, snapshotA.excluded);
  }, [snapshotA]);

  const compare = useMemo(() => (resultA ? buildCompare(resultA, result) : null), [resultA, result]);

  // 主题作用到 <html>
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);

  // 持久化(只存可序列化的工作状态)
  useEffect(() => {
    const payload: PersistedShape = {
      sampleId,
      convention,
      theme,
      gridBySample,
      excludedBySample,
      snapshotA,
    };
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
    } catch {
      /* 隐私模式等场景下静默失败, 应用仍可使用 */
    }
  }, [sampleId, convention, theme, gridBySample, excludedBySample, snapshotA]);

  const notify = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 2600);
  }, []);

  const setTheme = useCallback((t: ThemeMode) => setThemeState(t), []);
  const toggleTheme = useCallback(() => setThemeState((t) => (t === 'light' ? 'dark' : 'light')), []);

  const setSampleId = useCallback(
    (id: string) => {
      setSampleIdState(id);
      const s = getSample(id);
      setSelectedKey(s.spotlightCell ?? null);
      setSelectedPointId(null);
      setFocusPointId(null);
    },
    [],
  );

  const patchGrid = useCallback(
    (patch: Partial<GridConfig>) => {
      setGridBySample((prev) => ({
        ...prev,
        [sampleId]: { ...(prev[sampleId] ?? getSample(sampleId).defaultGrid), ...patch },
      }));
    },
    [sampleId],
  );

  const resetGrid = useCallback(() => {
    setGridBySample((prev) => ({ ...prev, [sampleId]: { ...getSample(sampleId).defaultGrid } }));
    notify('网格已恢复为本样片的默认对齐');
  }, [sampleId, notify]);

  const writeExcluded = useCallback(
    (next: Set<CellKey>) => {
      setExcludedBySample((prev) => ({ ...prev, [sampleId]: [...next].sort() }));
    },
    [sampleId],
  );

  const toggleExcluded = useCallback(
    (key: CellKey) => {
      setExcludedBySample((prev) => {
        const cur = new Set(prev[sampleId] ?? []);
        if (cur.has(key)) cur.delete(key);
        else cur.add(key);
        return { ...prev, [sampleId]: [...cur].sort() };
      });
    },
    [sampleId],
  );

  const setExcludedKeys = useCallback(
    (keys: Iterable<CellKey>, value: boolean) => {
      setExcludedBySample((prev) => {
        const cur = new Set(prev[sampleId] ?? []);
        for (const k of keys) {
          if (value) cur.add(k);
          else cur.delete(k);
        }
        return { ...prev, [sampleId]: [...cur].sort() };
      });
    },
    [sampleId],
  );

  const clearExcluded = useCallback(() => {
    writeExcluded(new Set());
    notify('已清空全部勾除格');
  }, [writeExcluded, notify]);

  const selectCell = useCallback((key: CellKey | null, opts?: { switchTab?: boolean }) => {
    setSelectedKey(key);
    if (key && opts?.switchTab !== false) setSideTab('cell');
  }, []);

  const selectPoint = useCallback((id: string | null) => {
    setSelectedPointId(id);
  }, []);

  const locatePoint = useCallback((id: string) => {
    setSelectedPointId(id);
    setFocusPointId(id);
    setFocusNonce((n) => n + 1);
    setTab('workbench');
    setSideTab('points');
  }, []);

  const pinCurrentAsA = useCallback(
    (label = '基准 A · 当前状态') => {
      const snap: Snapshot = {
        id: `A-${Date.now()}`,
        label,
        createdAt: Date.now(),
        sampleId,
        grid: { ...grid },
        convention,
        excluded: [...excluded].sort(),
      };
      setSnapshotA(snap);
      setCompareKey(null);
      setTab('compare');
      notify('已把当前计数冻结为基准 A');
    },
    [sampleId, grid, convention, excluded, notify],
  );

  const clearSnapshotA = useCallback(() => {
    setSnapshotA(null);
    setCompareKey(null);
  }, []);

  const loadDemoCompare = useCallback(() => {
    const demoSample = CORNER_SAMPLE;
    const demoGrid: GridConfig = { ox: 110, oy: 100, angleDeg: 0, cell: 80, cols: 10, rows: 7 };
    const variantGrid: GridConfig = { ox: 124, oy: 92, angleDeg: 3, cell: 80, cols: 10, rows: 7 };
    setSampleIdState(demoSample.id);
    setConvention('center');
    setGridBySample((prev) => ({ ...prev, [demoSample.id]: { ...demoGrid } }));
    setExcludedBySample((prev) => ({ ...prev, [demoSample.id]: [] }));
    setSnapshotA({
      id: 'A-demo',
      label: '基准 A · 默认格角对齐 · 圆心口径',
      createdAt: Date.now(),
      sampleId: demoSample.id,
      grid: demoGrid,
      convention: 'center',
      excluded: [],
    });
    // B = 当前实时状态: 网格平移+旋转、切整圆口径、勾掉 C3·R3 (key 2,2, P001 所在格号)
    window.setTimeout(() => {
      setConvention('whole');
      setGridBySample((prev) => ({ ...prev, [demoSample.id]: { ...variantGrid } }));
      setExcludedBySample((prev) => ({ ...prev, [demoSample.id]: ['2,2'] }));
    }, 0);
    setCompareKey(null);
    setTab('compare');
    notify('已载入演示对比: A=默认圆心口径, B=移位旋转+整圆口径+勾除 C3·R3');
  }, [notify]);

  const value: StoreValue = {
    sampleId,
    convention,
    theme,
    tab,
    sideTab,
    tool,
    grid,
    excluded,
    selectedKey,
    selectedPointId,
    focusPointId,
    focusNonce,
    compareKey,
    snapshotA,
    showAllIds,
    toast,
    sample,
    result,
    resultA,
    compare,
    setTab,
    setSideTab,
    setTool,
    setTheme,
    toggleTheme,
    setSampleId,
    patchGrid,
    resetGrid,
    setConvention,
    toggleExcluded,
    setExcludedKeys,
    clearExcluded,
    selectCell,
    selectPoint,
    locatePoint,
    setCompareKey,
    pinCurrentAsA,
    clearSnapshotA,
    loadDemoCompare,
    setShowAllIds,
    notify,
  };

  return <StoreContext.Provider value={value}>{children}</StoreContext.Provider>;
}

export function useReview(): StoreValue {
  const ctx = useContext(StoreContext);
  if (!ctx) throw new Error('useReview must be used within ReviewProvider');
  return ctx;
}
