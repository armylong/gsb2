import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { SAMPLES, getSample, initialTypo } from './samples';
import { DEFAULT_GRID, DEFAULT_TYPO, colWidthForMode } from './grid';
import type {
  ColumnCompare,
  ColumnId,
  ColumnMetrics,
  ColState,
  GridConfig,
  ModeId,
  Selection,
  TypoSettings,
  AuditIssue,
} from './types';
import { measureColumn, measureReference, resolveLine, auditColumn } from './measure';
import { buildCompare } from './compare';
import { computeSnapPlan } from './snap';
import { buildChecklistCsv, downloadTextFile, checklistFilename } from './csv';
import ColumnSheet, { type ResolvedSelection } from './components/ColumnSheet';
import SidePanel from './components/SidePanel';
import InspectorDock, { type DockTab } from './components/InspectorDock';
import { Segmented, IconDownload, IconPrint } from './components/controls';

const COL_IDS: ColumnId[] = ['left', 'right'];

function initialCols(sampleId: string): Record<ColumnId, ColState> {
  const s = getSample(sampleId);
  return {
    left: {
      typo: initialTypo(s, 'left', DEFAULT_TYPO),
      lock: s.columns.left.lock ?? false,
      originShift: s.columns.left.originShift ?? 0,
      snap: null,
    },
    right: {
      typo: initialTypo(s, 'right', DEFAULT_TYPO),
      lock: s.columns.right.lock ?? false,
      originShift: s.columns.right.originShift ?? 0,
      snap: null,
    },
  };
}

function initialRefs(sampleId: string): Record<ColumnId, TypoSettings> {
  return {
    left: { ...initialCols(sampleId).left.typo },
    right: { ...initialCols(sampleId).right.typo },
  };
}

export default function App() {
  const [sampleId, setSampleId] = useState(SAMPLES[0].id);
  const sample = getSample(sampleId);
  const [mode, setMode] = useState<ModeId>(sample.mode ?? 'screen');
  const [grid, setGrid] = useState<GridConfig>({ ...DEFAULT_GRID, ...(sample.grid ?? {}) });
  const [cols, setCols] = useState<Record<ColumnId, ColState>>(() => initialCols(SAMPLES[0].id));
  const [refs, setRefs] = useState<Record<ColumnId, TypoSettings>>(() => initialRefs(SAMPLES[0].id));
  const [selection, setSelection] = useState<Selection | null>(null);
  const [dockTab, setDockTab] = useState<DockTab>('line');
  const [metrics, setMetrics] = useState<Record<ColumnId, ColumnMetrics | null>>({ left: null, right: null });
  const [beforeMetrics, setBeforeMetrics] = useState<Record<ColumnId, ColumnMetrics | null>>({
    left: null,
    right: null,
  });
  const [snapBusy, setSnapBusy] = useState<ColumnId | null>(null);

  const leftSheetRef = useRef<HTMLDivElement>(null);
  const rightSheetRef = useRef<HTMLDivElement>(null);
  const sheetRefs: Record<ColumnId, RefObject<HTMLDivElement>> = {
    left: leftSheetRef,
    right: rightSheetRef,
  };

  // ---- 测量调度：渲染后同步测量真实 DOM，ResizeObserver / 字体就绪 / 延时兜底重测 ----
  useLayoutEffect(() => {
    let cancelled = false;
    const run = () => {
      const live = {} as Record<ColumnId, ColumnMetrics>;
      const before = {} as Record<ColumnId, ColumnMetrics>;
      for (const c of COL_IDS) {
        const sheet = sheetRefs[c].current;
        if (!sheet) continue;
        live[c] = measureColumn(sheet);
        before[c] = measureReference(sheet, refs[c]);
      }
      if (!cancelled) {
        setMetrics((prev) => ({ ...prev, ...live }));
        setBeforeMetrics((prev) => ({ ...prev, ...before }));
      }
    };
    run();
    const ro = new ResizeObserver(() => run());
    COL_IDS.forEach((c) => {
      const el = sheetRefs[c].current;
      if (el) ro.observe(el);
    });
    let fontCancelled = false;
    if (document.fonts?.ready) {
      document.fonts.ready.then(() => {
        if (!fontCancelled && !cancelled) run();
      }).catch(() => undefined);
    }
    const timer = window.setTimeout(run, 160);
    return () => {
      cancelled = true;
      fontCancelled = true;
      ro.disconnect();
      window.clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cols, refs, sampleId, mode]);

  // ---- 对比、审计、选中行解析 ----
  const compares = useMemo(() => {
    const out = {} as Record<ColumnId, ColumnCompare | null>;
    for (const c of COL_IDS) {
      const live = metrics[c];
      out[c] = live ? buildCompare(c, live, beforeMetrics[c] ?? null, grid, cols[c].originShift) : null;
    }
    return out;
  }, [metrics, beforeMetrics, grid, cols]);

  const audits = useMemo(() => {
    const out = {} as Record<ColumnId, AuditIssue[]>;
    for (const c of COL_IDS) out[c] = metrics[c] ? auditColumn(c, metrics[c]!) : [];
    return out;
  }, [metrics]);

  const resolvedMap = useMemo(() => {
    const out: Record<ColumnId, ResolvedSelection | null> = { left: null, right: null };
    if (selection) {
      const m = metrics[selection.col];
      if (m) {
        const line = resolveLine(m, selection.blockId, selection.charOffset);
        const block = m.blocks.find((b) => b.id === selection.blockId) ?? null;
        if (line && block) out[selection.col] = { line, block };
      }
    }
    return out;
  }, [selection, metrics]);

  // 供 scripts/verify.mjs 做自动化校验
  const debugRef = useRef({ metrics, beforeMetrics, compares, cols, grid, selection, sampleId, mode });
  debugRef.current = { metrics, beforeMetrics, compares, cols, grid, selection, sampleId, mode };
  useEffect(() => {
    (window as unknown as { __proofer?: unknown }).__proofer = {
      get state() {
        return debugRef.current;
      },
      buildCsv: () =>
        buildChecklistCsv({
          sample: getSample(debugRef.current.sampleId),
          mode: debugRef.current.mode,
          grid: debugRef.current.grid,
          cols: debugRef.current.cols,
          metrics: debugRef.current.metrics,
          compares: debugRef.current.compares,
        }),
    };
  }, []);

  // ---- 事件处理 ----
  const patchGrid = useCallback((patch: Partial<GridConfig>) => {
    setGrid((g) => ({ ...g, ...patch }));
    // 试排的行距倍数与补白是按当前网格间距/起点求解的；网格相位变化后旧方案失效
    if (patch.pitch != null || patch.origin != null) {
      setCols((prev) => ({
        left: { ...prev.left, snap: null },
        right: { ...prev.right, snap: null },
      }));
    }
  }, []);

  /** 滑块手势开始：把当前排版参数冻结为「变动前」基准 */
  const startTypoGesture = useCallback(
    (col: ColumnId) => {
      setRefs((r) => ({ ...r, [col]: { ...cols[col].typo } }));
    },
    [cols],
  );

  const changeTypo = useCallback((col: ColumnId, patch: Partial<TypoSettings>) => {
    setCols((prev) => ({
      ...prev,
      [col]: { ...prev[col], typo: { ...prev[col].typo, ...patch }, snap: null },
    }));
  }, []);

  const toggleLock = useCallback((col: ColumnId) => {
    setCols((prev) => ({ ...prev, [col]: { ...prev[col], lock: !prev[col].lock } }));
  }, []);

  const setOriginShift = useCallback((col: ColumnId, v: number) => {
    setCols((prev) => ({ ...prev, [col]: { ...prev[col], originShift: v, snap: null } }));
  }, []);

  const selectSample = useCallback((id: string) => {
    const s = getSample(id);
    setSampleId(id);
    setMode(s.mode ?? 'screen');
    setGrid({ ...DEFAULT_GRID, ...(s.grid ?? {}) });
    setCols(initialCols(id));
    setRefs(initialRefs(id));
    setSelection(null);
    setDockTab('line');
  }, []);

  const resetAll = useCallback(() => {
    setRefs((r) => ({ left: { ...cols.left.typo }, right: { ...cols.right.typo } }));
    setCols(initialCols(sampleId));
    setGrid({ ...DEFAULT_GRID, ...(sample.grid ?? {}) });
    setMode(sample.mode ?? 'screen');
    setSelection(null);
  }, [cols, sample, sampleId]);

  const runSnap = useCallback(
    (col: ColumnId, scope: 'block' | 'column', blockId?: string) => {
      const sheet = sheetRefs[col].current;
      if (!sheet || cols[col].lock) return;
      setSnapBusy(col);
      window.setTimeout(() => {
        try {
          const plan = computeSnapPlan(sheet, cols[col], grid, scope, blockId);
          setCols((prev) => ({ ...prev, [col]: { ...prev[col], snap: plan } }));
          const anchorBlock = scope === 'block' ? blockId : plan.rows[0]?.blockId;
          if (anchorBlock) setSelection({ col, blockId: anchorBlock, charOffset: 0 });
        } finally {
          setSnapBusy(null);
        }
      }, 40);
    },
    [cols, grid],
  );

  const clearSnap = useCallback((col: ColumnId) => {
    setCols((prev) => ({ ...prev, [col]: { ...prev[col], snap: null } }));
  }, []);

  const locate = useCallback((s: Selection) => {
    setSelection(s);
    setDockTab('line');
  }, []);

  const downloadChecklist = useCallback(() => {
    const csv = buildChecklistCsv({ sample, mode, grid, cols, metrics, compares });
    downloadTextFile(checklistFilename(sample.id, mode), csv);
  }, [sample, mode, grid, cols, metrics, compares]);

  const width = colWidthForMode(mode);

  return (
    <div className="app">
      <header className="topbar no-print">
        <div className="brand">
          <span className="brand-mark" aria-hidden>
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
              <path d="M3 7h18M3 12h18M3 17h18" />
              <path d="M7 4v6M17 14v6" opacity="0.7" />
            </svg>
          </span>
          <div className="brand-text">
            <h1>基线校样台</h1>
            <p>React + TypeScript · 双栏课程页文字基线网格校样</p>
          </div>
        </div>

        <div className="topbar-controls">
          <label className="sample-picker">
            <span>可试样稿</span>
            <select value={sampleId} onChange={(e) => selectSample(e.target.value)} aria-label="选择可试样稿">
              {SAMPLES.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </label>

          <Segmented<ModeId>
            value={mode}
            onChange={setMode}
            options={[
              { value: 'screen', label: '普通屏幕宽度' },
              { value: 'print', label: '打印宽度' },
            ]}
          />

          <button type="button" className="btn btn-top" onClick={() => window.print()}>
            <IconPrint />
            打印校样
          </button>
          <button type="button" className="btn btn-primary" onClick={downloadChecklist}>
            <IconDownload />
            下载基线检查表 CSV
          </button>
          <button type="button" className="btn btn-top btn-ghost-top" onClick={resetAll}>
            重置
          </button>
        </div>
      </header>

      <div className="shell">
        <aside className="panel panel-left no-print">
          <SidePanel
            grid={grid}
            onGrid={patchGrid}
            cols={cols}
            sample={sample}
            selection={selection}
            snapBusy={snapBusy}
            onTypoStart={startTypoGesture}
            onTypoChange={changeTypo}
            onLock={toggleLock}
            onOriginShift={setOriginShift}
            onSnapColumn={(c) => runSnap(c, 'column')}
            onSnapBlock={(c, id) => runSnap(c, 'block', id)}
            onClearSnap={clearSnap}
          />
        </aside>

        <main className="workspace">
          <div className="stage-intro no-print">
            <strong>{sample.name}</strong>
            <span className="stage-desc">{sample.desc}</span>
            <span className="width-badge">
              {mode === 'print' ? 'A4 打印宽度 · 96dpi' : '普通屏幕宽度'} · 栏宽 {width}px
            </span>
          </div>

          <div className="stage-scroll">
            <div className="stage">
              <ColumnSheet
                colId="left"
                blocks={sample.columns.left.blocks}
                state={cols.left}
                grid={grid}
                width={width}
                metrics={metrics.left}
                compare={compares.left}
                resolved={resolvedMap.left}
                sheetRef={leftSheetRef}
                onSelect={setSelection}
                onToggleLock={() => toggleLock('left')}
                onRunColumnSnap={() => runSnap('left', 'column')}
                snapBusy={snapBusy === 'left'}
              />
              <ColumnSheet
                colId="right"
                blocks={sample.columns.right.blocks}
                state={cols.right}
                grid={grid}
                width={width}
                metrics={metrics.right}
                compare={compares.right}
                resolved={resolvedMap.right}
                sheetRef={rightSheetRef}
                onSelect={setSelection}
                onToggleLock={() => toggleLock('right')}
                onRunColumnSnap={() => runSnap('right', 'column')}
                snapBusy={snapBusy === 'right'}
              />
            </div>
          </div>

          <InspectorDock
            tab={dockTab}
            onTab={setDockTab}
            selection={selection}
            resolvedMap={resolvedMap}
            grid={grid}
            metrics={metrics}
            compares={compares}
            audits={audits}
            cols={cols}
            onLocate={locate}
          />
        </main>
      </div>
    </div>
  );
}
