import { useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react';
import type {
  AllocMethod,
  ImportedTable,
  LayerVisibility,
  RouteRecord,
  SegmentRecord,
  ThemeMode,
} from './types';
import { computeAdjustment, computeRoute } from './lib/geometry';
import { buildAdjustmentCsv, downloadCsv, readAdjustmentCsv } from './lib/csv';
import { createPresetRoutes, createSegmentId, resetPreset } from './lib/presets';
import MapView from './components/MapView';
import SegmentTable from './components/SegmentTable';
import { AdjustCard, AnalysisCard, DetailCard, ImportCard } from './components/Panels';

const DEFAULT_LAYERS: LayerVisibility = {
  grid: true,
  hand: true,
  adjusted: true,
  residual: true,
  imported: true,
  labels: true,
};

const LAYER_DEFS: { key: keyof LayerVisibility; label: string; color: string }[] = [
  { key: 'grid', label: '网格坐标', color: 'var(--ink-3)' },
  { key: 'hand', label: '手记路径', color: 'var(--blue)' },
  { key: 'adjusted', label: '试调路径', color: 'var(--orange)' },
  { key: 'residual', label: '闭合差值', color: 'var(--red)' },
  { key: 'imported', label: '读回路径', color: 'var(--aqua)' },
  { key: 'labels', label: '段标签', color: 'var(--ink-2)' },
];

const ROUTE_DOT: Record<string, string> = {
  'loop-origin': 'var(--blue)',
  'base-point': 'var(--orange)',
  'missing-record': 'var(--warn)',
};

interface Notice {
  kind: 'ok' | 'error';
  text: string;
}

function initialTheme(): ThemeMode {
  try {
    const saved = localStorage.getItem('pace-review-theme');
    if (saved === 'light' || saved === 'dark') return saved;
  } catch {
    /* 隐私模式下 localStorage 可能不可用 */
  }
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

export default function App() {
  const [routes, setRoutes] = useState<RouteRecord[]>(() => createPresetRoutes());
  const [activeId, setActiveId] = useState<string>('loop-origin');
  const [selectedId, setSelectedId] = useState<string | null>('a1');
  const [method, setMethod] = useState<AllocMethod>('equal');
  const [layers, setLayers] = useState<LayerVisibility>(DEFAULT_LAYERS);
  const [theme, setTheme] = useState<ThemeMode>(initialTheme);
  const [imported, setImported] = useState<ImportedTable | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    try {
      localStorage.setItem('pace-review-theme', theme);
    } catch {
      /* ignore */
    }
  }, [theme]);

  const route = useMemo(
    () => routes.find((r) => r.id === activeId) ?? routes[0],
    [routes, activeId],
  );

  const model = useMemo(() => computeRoute(route), [route]);
  const equalResult = useMemo(() => computeAdjustment(model, route.segments, 'equal'), [model, route.segments]);
  const lengthResult = useMemo(() => computeAdjustment(model, route.segments, 'length'), [model, route.segments]);
  const adjustment = method === 'equal' ? equalResult : lengthResult;
  const otherResult = method === 'equal' ? lengthResult : equalResult;

  /* ---------------- 记录编辑 ---------------- */

  const patchRoute = (updater: (r: RouteRecord) => RouteRecord) => {
    setRoutes((rs) => rs.map((r) => (r.id === route.id ? updater(r) : r)));
  };

  const handleUpdateSegment = (segId: string, patch: Partial<SegmentRecord>) => {
    patchRoute((r) => ({
      ...r,
      segments: r.segments.map((s) => (s.id === segId ? { ...s, ...patch } : s)),
    }));
  };

  const handleToggleLock = (segId: string) => {
    patchRoute((r) => ({
      ...r,
      segments: r.segments.map((s) => (s.id === segId ? { ...s, locked: !s.locked } : s)),
    }));
  };

  const handleLockAll = () => {
    patchRoute((r) => ({ ...r, segments: r.segments.map((s) => ({ ...s, locked: true })) }));
  };

  const handleUnlockAll = () => {
    patchRoute((r) => ({ ...r, segments: r.segments.map((s) => ({ ...s, locked: false })) }));
  };

  const handleDeleteSegment = (segId: string) => {
    patchRoute((r) => ({ ...r, segments: r.segments.filter((s) => s.id !== segId) }));
    if (selectedId === segId) {
      const remaining = route.segments.filter((s) => s.id !== segId);
      setSelectedId(remaining[0]?.id ?? null);
    }
  };

  const handleAddSegment = () => {
    const id = createSegmentId();
    const seg: SegmentRecord = {
      id,
      name: `新段 ${route.segments.length + 1}`,
      angleMode: 'relative',
      angleInput: 0,
      steps: 20,
      pace: route.defaultPace,
      locked: false,
    };
    patchRoute((r) => ({ ...r, segments: [...r.segments, seg] }));
    setSelectedId(id);
  };

  /* ---------------- 路线 / 恢复 ---------------- */

  const handleSwitchRoute = (id: string) => {
    if (id === activeId) return;
    const next = routes.find((r) => r.id === id);
    setActiveId(id);
    setSelectedId(next?.segments[0]?.id ?? null);
    setImported(null);
    setNotice(null);
  };

  const handleResetRoute = () => {
    const fresh = resetPreset(route.presetKey);
    setRoutes((rs) => rs.map((r) => (r.id === route.id ? fresh : r)));
    setSelectedId(fresh.segments[0]?.id ?? null);
    setImported(null);
    setNotice({ kind: 'ok', text: `已恢复「${fresh.name}」的原始手记，试调锁定与读回层已清空。` });
  };

  /* ---------------- 图 / 表双向定位 ---------------- */

  const handleSelectFromMap = (id: string) => {
    setSelectedId(id);
    document.getElementById(`seg-row-${id}`)?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  };

  const handleSelectFromTable = (id: string) => {
    setSelectedId(id);
  };

  const handleFocusMap = () => {
    document.getElementById('map-card')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  /* ---------------- 导出 / 读回 ---------------- */

  const handleExport = () => {
    try {
      const csv = buildAdjustmentCsv(route, model, adjustment);
      const safeName = route.name
        .replace(/[\\/:*?"<>|·\s]+/g, '-')
        .replace(/-+/g, '-')
        .replace(/^-|-$/g, '');
      downloadCsv(`逐段调整表-${safeName}-${method === 'equal' ? '平均分配' : '长度比例'}.csv`, csv);
      setNotice({
        kind: 'ok',
        text: `已导出 ${route.segments.length} 段的逐段调整表（含原位移、校正量与修正后位移）。可用“读回调整表”验证重加终点。`,
      });
    } catch (err) {
      setNotice({ kind: 'error', text: `导出失败：${err instanceof Error ? err.message : String(err)}` });
    }
  };

  const handleImportClick = () => fileInputRef.current?.click();

  const handleFileChange = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      const table = readAdjustmentCsv(file.name, text, route);
      setImported(table);
      setNotice({
        kind: table.residualMagnitude < 1e-4 ? 'ok' : 'error',
        text:
          table.residualMagnitude < 1e-4
            ? `读回成功：${table.rowCount} 行位移重新累加后回到指定闭合点（剩余 ${table.residualMagnitude.toFixed(6)} m）。`
            : `读回完成，但重加终点距基点仍有 ${table.residualMagnitude.toFixed(3)} m，详见“读回调整表”卡片。`,
      });
    } catch (err) {
      setImported(null);
      setNotice({ kind: 'error', text: `读回失败：${err instanceof Error ? err.message : String(err)}` });
    }
  };

  const toggleLayer = (key: keyof LayerVisibility) =>
    setLayers((l) => ({ ...l, [key]: !l[key] }));

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand">
          <div className="brand-mark" aria-hidden="true">
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none">
              <path d="M5 19c0-6 4-9 7-12 2 3 7 5 7 11" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
              <circle cx="5" cy="19" r="2.2" fill="currentColor" />
              <path d="M19 19h-4" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
            </svg>
          </div>
          <div>
            <h1>操场步测 · 平面走步复核</h1>
            <p>起点 · 每段朝向与步长重绘路径 ｜ 闭合差量得清 ｜ 两种课堂合拢可比较 ｜ 数据全在本地</p>
          </div>
        </div>

        <nav className="route-tabs" aria-label="选择内置路线">
          {routes.map((r) => (
            <button
              key={r.id}
              type="button"
              className={`route-tab ${r.id === activeId ? 'active' : ''}`}
              aria-pressed={r.id === activeId}
              onClick={() => handleSwitchRoute(r.id)}
            >
              <span className="tab-dot" style={{ background: ROUTE_DOT[r.presetKey] ?? 'var(--ink-3)' }} />
              {r.name}
            </button>
          ))}
        </nav>

        <div className="top-actions">
          <button
            type="button"
            className="btn"
            onClick={handleExport}
            disabled={!model.allComplete}
            title={
              model.allComplete
                ? '导出当前方案的逐段调整表 CSV'
                : '存在未录全的段，无法计算完整调整表；补全记录后再导出'
            }
          >
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" aria-hidden="true">
              <path d="M12 4v11m0 0 4-4m-4 4-4-4M5 19h14" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
            导出调整表
          </button>
          <button type="button" className="btn btn-primary" onClick={handleImportClick}>
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" aria-hidden="true">
              <path d="M12 16V5m0 0 4 4m-4-4L8 9M5 19h14" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
            读回调整表
          </button>
          <button type="button" className="btn btn-quiet" onClick={handleResetRoute} title="放弃所有编辑与锁定，恢复该内置路线的原始手记">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" aria-hidden="true">
              <path d="M4 10a8 8 0 1 1 2.3 6.3M4 10V4m0 6h6" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
            恢复手记
          </button>
          <button
            type="button"
            className="btn icon-btn theme-toggle"
            onClick={() => setTheme((t) => (t === 'light' ? 'dark' : 'light'))}
            aria-label={theme === 'light' ? '切换到深色模式' : '切换到浅色模式'}
            title={theme === 'light' ? '深色模式' : '浅色模式'}
          >
            {theme === 'light' ? (
              <svg width="17" height="17" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                <path d="M20 14.5A8.5 8.5 0 0 1 9.5 4a8.5 8.5 0 1 0 10.5 10.5Z" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" />
              </svg>
            ) : (
              <svg width="17" height="17" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                <circle cx="12" cy="12" r="4" stroke="currentColor" strokeWidth="2" />
                <path d="M12 2.5v2.5M12 19v2.5M2.5 12H5M19 12h2.5M5 5l1.8 1.8M17.2 17.2 19 19M19 5l-1.8 1.8M6.8 17.2 5 19" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
              </svg>
            )}
          </button>
          <input ref={fileInputRef} type="file" accept=".csv,text/csv" style={{ display: 'none' }} onChange={handleFileChange} />
        </div>
      </header>

      {notice && (
        <div
          className={`banner ${notice.kind === 'ok' ? 'banner-ok' : 'banner-err'}`}
          style={{ marginTop: 14 }}
          role={notice.kind === 'error' ? 'alert' : 'status'}
        >
          <span className="banner-ico">{notice.kind === 'ok' ? '✓' : '⚠'}</span>
          <span style={{ flex: 1 }}>{notice.text}</span>
          <button
            type="button"
            aria-label="关闭提示"
            onClick={() => setNotice(null)}
            style={{ background: 'none', border: 0, color: 'inherit', fontSize: 16, lineHeight: 1, padding: '0 2px' }}
          >
            ×
          </button>
        </div>
      )}

      <div className="banner banner-info" style={{ marginTop: 14 }}>
        <span className="banner-ico">📋</span>
        <span>{route.story}</span>
      </div>

      <div className="layout">
        <section className="card map-card-grid" id="map-card" aria-label="平面走步图">
            <div className="card-head">
              <h2 className="card-title">
                <span className="title-ico" aria-hidden="true">
                  <svg width="17" height="17" viewBox="0 0 24 24" fill="none">
                    <path d="M9 4 3 6.5v13L9 17l6 2.5 6-2.5v-13L15 6 9 4Z" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" />
                    <path d="M9 4v13M15 6v13.5" stroke="currentColor" strokeWidth="1.8" />
                  </svg>
                </span>
                同一张平面图
              </h2>
              <div className="layer-chips" role="group" aria-label="图层开关">
                {LAYER_DEFS.map((def) => (
                  <button
                    key={def.key}
                    type="button"
                    className={`chip ${layers[def.key] ? '' : 'off'}`}
                    aria-pressed={layers[def.key]}
                    onClick={() => toggleLayer(def.key)}
                  >
                    <span className="chip-dot" style={{ background: def.color }} />
                    {def.label}
                  </button>
                ))}
              </div>
            </div>
            <div className="map-legend">
              <span className="legend-item">
                <span className="legend-swatch" style={{ borderTopColor: 'var(--blue)' }} />
                手记路径（原始记录）
              </span>
              <span className="legend-item">
                <span className="legend-swatch" style={{ borderTopColor: 'var(--orange)', borderTopStyle: 'dashed' }} />
                试调路径（当前合拢方案）
              </span>
              <span className="legend-item">
                <span className="legend-swatch" style={{ borderTopColor: 'var(--red)' }} />
                闭合差 E → B
              </span>
              {imported && (
                <span className="legend-item">
                  <span className="legend-swatch" style={{ borderTopColor: 'var(--aqua)', borderTopStyle: 'dotted' }} />
                  读回调整表路径
                </span>
              )}
              <span className="legend-item">
                <span className="legend-marker" style={{ borderRadius: '50%', background: 'var(--blue)' }} />
                起点 O
              </span>
              <span className="legend-item">
                <span
                  className="legend-marker"
                  style={{ transform: 'rotate(45deg)', background: 'var(--ink)', borderRadius: 2 }}
                />
                指定闭合点 B
              </span>
            </div>
            <MapView
              route={route}
              model={model}
              adjustment={adjustment}
              imported={imported}
              layers={layers}
              selectedId={selectedId}
              onSelect={handleSelectFromMap}
            />
            <div className="map-status">
              <span>
                比例尺与网格按米自动取整 · 方位约定 0°=正北、顺时针 · 图中所有坐标单位为米
              </span>
              <span>
                {model.allComplete
                  ? `路径总长 ${model.totalRecordedLength.toFixed(2)} m · ${route.segments.length} 段`
                  : `仅可确定 ${model.knownPrefixCount}/${route.segments.length} 段`}
              </span>
            </div>
          </section>

        <SegmentTable
            route={route}
            model={model}
            selectedId={selectedId}
            onSelect={handleSelectFromTable}
            onUpdateSegment={handleUpdateSegment}
            onToggleLock={handleToggleLock}
            onDeleteSegment={handleDeleteSegment}
            onAddSegment={handleAddSegment}
        />

        <aside className="side-col" aria-label="复核与调整面板">
          <AnalysisCard route={route} model={model} />
          <AdjustCard
            route={route}
            method={method}
            onMethodChange={setMethod}
            adjustment={adjustment}
            other={otherResult}
            selectedId={selectedId}
            onSelect={handleSelectFromTable}
            onLockAll={handleLockAll}
            onUnlockAll={handleUnlockAll}
          />
          {imported && <ImportCard imported={imported} onClear={() => setImported(null)} />}
          <DetailCard
            route={route}
            model={model}
            adjustment={adjustment}
            other={otherResult}
            selectedId={selectedId}
            imported={imported}
            onFocusMap={handleFocusMap}
          />
        </aside>
      </div>

      <footer className="page-foot">
        计算口径：每段位移 = 段长（步数 × 平均步长）× 方位角单位向量；相对转角沿未归一化累计链相加，绘图前归一化到 [0,360)。
        合拢分配以位移向量校正实现，两种方法均保证可改段校正之和等于闭合差；锁定段位移保持不变。
        导出的 CSV 含逐段「修正后 dx/dy」，读回时按表中位移从起点重新累加即可验证修正终点。所有数据仅保存在当前浏览器页面内存中，不上传任何服务器。
      </footer>
    </div>
  );
}
