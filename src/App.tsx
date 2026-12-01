import { useEffect, useMemo, useRef, useState } from 'react';
import { COLUMNS, generateRows } from './lib/sampleData';
import {
  clearConfig,
  defaultConfig,
  loadConfig,
  saveConfig,
  SCROLL_KEY,
  writeLegacyV2ForDemo,
} from './lib/config';
import { applyView, buildVisibleColumns } from './lib/gridModel';
import type { FocusNotice, SortState, StoredColumnConfigV3 } from './lib/types';
import { CollationGrid, type GridHandle } from './components/CollationGrid';
import { Toolbar } from './components/Toolbar';
import { Checklist } from './components/Checklist';

export default function App() {
  const allRows = useMemo(() => generateRows(3000), []);
  const [config, setConfig] = useState<StoredColumnConfigV3>(() => loadConfig(COLUMNS));
  const [category, setCategory] = useState('全部');
  const [sort, setSort] = useState<SortState | null>(null);
  const [notice, setNotice] = useState<FocusNotice | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const gridRef = useRef<GridHandle>(null);
  const scrollSaveTimer = useRef<number>(0);

  // 列配置变化即持久化
  useEffect(() => {
    saveConfig(config);
  }, [config]);

  // 提示自动消失
  useEffect(() => {
    if (!notice) return;
    const t = window.setTimeout(() => setNotice(null), 4200);
    return () => window.clearTimeout(t);
  }, [notice]);
  useEffect(() => {
    if (!toast) return;
    const t = window.setTimeout(() => setToast(null), 2600);
    return () => window.clearTimeout(t);
  }, [toast]);

  const viewRows = useMemo(() => applyView(allRows, category, sort), [allRows, category, sort]);
  const visibleColumns = useMemo(() => buildVisibleColumns(COLUMNS, config), [config]);
  const totalContentWidth = useMemo(
    () => visibleColumns.reduce((sum, c) => sum + c.width, 0),
    [visibleColumns],
  );

  const handleColumnResize = (id: string, width: number) =>
    setConfig((cfg) => ({ ...cfg, widths: { ...cfg.widths, [id]: width } }));

  const handleScrollChange = (top: number, left: number) => {
    window.clearTimeout(scrollSaveTimer.current);
    scrollSaveTimer.current = window.setTimeout(() => {
      try {
        localStorage.setItem(SCROLL_KEY, JSON.stringify({ top, left }));
      } catch {
        /* ignore */
      }
    }, 250);
  };

  const handleJumpRow = (seq: number) => {
    const index = viewRows.findIndex((r) => r.seq === seq);
    if (index < 0) {
      setNotice({
        kind: 'fallback',
        message: `当前筛选结果中没有序号 ${seq} 的词条, 请先切回「全部」类别。`,
        timestamp: Date.now(),
      });
      return;
    }
    gridRef.current?.scrollToRowIndex(index);
  };

  const handleResetConfig = () => {
    clearConfig();
    setConfig(defaultConfig(COLUMNS));
    setNotice({ kind: 'reset', message: '列配置已恢复默认(刷新后同样生效)。', timestamp: Date.now() });
  };

  const handleLoadLegacy = () => {
    writeLegacyV2ForDemo(COLUMNS, 1);
    location.reload();
  };

  return (
    <div className="app">
      <header className="app-header">
        <h1>宽校勘表组件</h1>
        <p>
          虚构训诂书《方雅校勘记》· {allRows.length} 条词条 · 9 个出处列分属 3 个版本系统 ·
          单表 sticky 冻结 + 变高虚拟滚动
        </p>
      </header>

      <Toolbar
        category={category}
        sort={sort}
        config={config}
        columns={COLUMNS}
        visibleCount={visibleColumns.length}
        onCategory={setCategory}
        onSort={setSort}
        onConfigChange={setConfig}
        onResetConfig={handleResetConfig}
        onLoadLegacy={handleLoadLegacy}
        onJumpRow={handleJumpRow}
      />

      <div className="notice-zone">
        {notice && (
          <div className={`notice notice-${notice.kind}`} role="status">
            <strong>
              {notice.kind === 'kept' ? '焦点保持' : notice.kind === 'fallback' ? '焦点回退' : '提示'}:
            </strong>{' '}
            {notice.message}
          </div>
        )}
        {toast && (
          <div className="toast" role="status">
            {toast}
          </div>
        )}
      </div>

      <main className="main-area">
        <CollationGrid
          ref={gridRef}
          rows={viewRows}
          columns={visibleColumns}
          frozenCount={config.frozenCount}
          totalContentWidth={totalContentWidth}
          onNotice={setNotice}
          onColumnResize={handleColumnResize}
          onCopyToast={setToast}
          onScrollChange={handleScrollChange}
        />
        <Checklist
          rowCount={viewRows.length}
          onJumpRow={handleJumpRow}
          onLoadLegacy={handleLoadLegacy}
        />
      </main>

      <footer className="app-footer">
        当前结果 {viewRows.length} 行 · 可见列 {visibleColumns.length} · 配置 schema v3,
        存于 localStorage(刷新可恢复)
      </footer>
    </div>
  );
}
