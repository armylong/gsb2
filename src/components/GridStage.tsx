import { useCallback, useEffect, useRef, useState } from 'react';
import { useReview } from '../state/store';
import { MapLayers } from './MapLayers';
import { RulesCard } from './RulesCard';
import { MAP_COLORS } from '../core/colors';
import { cellLabel, type CellKey } from '../core/types';

interface ViewTransform {
  k: number;
  x: number;
  y: number;
}

interface DragState {
  kind: 'pan' | 'grid' | 'paint' | 'point';
  pointerId: number;
  startClientX: number;
  startClientY: number;
  moved: boolean;
  key?: CellKey;
  startView?: ViewTransform;
  startScene?: { x: number; y: number };
  startGrid?: { ox: number; oy: number };
  paintValue?: boolean;
  lastPaintKey?: CellKey;
  pointId?: string;
}

interface TooltipState {
  x: number;
  y: number;
  content: React.ReactNode;
}

const MIN_K = 0.55;
const MAX_K = 14;
const clampK = (k: number) => Math.min(MAX_K, Math.max(MIN_K, k));

function boundaryShort(b: string): string {
  switch (b) {
    case 'corner':
      return '压公共角';
    case 'vertical-line':
      return '压公共竖线';
    case 'horizontal-line':
      return '压公共横线';
    case 'outer-line':
      return '压外框/交点';
    case 'outer-corner':
      return '压外框角';
    case 'outside-grid':
      return '网格外';
    default:
      return '格内';
  }
}

export function GridStage() {
  const store = useReview();
  const {
    sample,
    result,
    grid,
    tool,
    selectedKey,
    selectedPointId,
    focusPointId,
    focusNonce,
    showAllIds,
  } = store;

  const wrapRef = useRef<HTMLDivElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const [view, setView] = useState<ViewTransform>({ k: 1, x: 0, y: 0 });
  const [dragging, setDragging] = useState(false);
  const [tooltip, setTooltip] = useState<TooltipState | null>(null);
  const [rulesOpen, setRulesOpen] = useState(false);
  const dragRef = useRef<DragState | null>(null);
  const viewRef = useRef(view);
  viewRef.current = view;

  const clientToViewBox = useCallback((clientX: number, clientY: number) => {
    const svg = svgRef.current;
    if (!svg) return { x: 0, y: 0 };
    const ctm = svg.getScreenCTM();
    if (!ctm) return { x: 0, y: 0 };
    const pt = svg.createSVGPoint();
    pt.x = clientX;
    pt.y = clientY;
    const p = pt.matrixTransform(ctm.inverse());
    return { x: p.x, y: p.y };
  }, []);

  const clientToScene = useCallback(
    (clientX: number, clientY: number) => {
      const vb = clientToViewBox(clientX, clientY);
      const v = viewRef.current;
      return { x: (vb.x - v.x) / v.k, y: (vb.y - v.y) / v.k };
    },
    [clientToViewBox],
  );

  // 滚轮缩放(原生监听以便 preventDefault)
  useEffect(() => {
    const svg = svgRef.current;
    if (!svg) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const vb = clientToViewBox(e.clientX, e.clientY);
      setView((v) => {
        const factor = Math.exp(-e.deltaY * 0.0016);
        const k2 = clampK(v.k * factor);
        const ratio = k2 / v.k;
        return { k: k2, x: vb.x - ratio * (vb.x - v.x), y: vb.y - ratio * (vb.y - v.y) };
      });
    };
    svg.addEventListener('wheel', onWheel, { passive: false });
    return () => svg.removeEventListener('wheel', onWheel);
  }, [clientToViewBox]);

  // 从点清单/对比页定位点时, 居中放大到该点
  useEffect(() => {
    if (focusNonce === 0 || !focusPointId) return;
    const p = sample.dots.find((d) => d.id === focusPointId);
    if (!p) return;
    setView({
      k: 3,
      x: sample.width / 2 - 3 * p.x,
      y: sample.height / 2 - 3 * p.y,
    });
  }, [focusNonce, focusPointId, sample]);

  const zoomBy = useCallback((factor: number) => {
    setView((v) => {
      const k2 = clampK(v.k * factor);
      const ratio = k2 / v.k;
      const cx = 500; // 样片宽 1000 的一半(所有样片同尺寸)
      const cy = 360;
      return { k: k2, x: cx - ratio * (cx - v.x), y: cy - ratio * (cy - v.y) };
    });
  }, []);

  const resetView = useCallback(() => setView({ k: 1, x: 0, y: 0 }), []);

  const showTooltipFor = useCallback(
    (e: React.PointerEvent<SVGSVGElement>) => {
      const wrap = wrapRef.current;
      if (!wrap) return;
      const target = e.target as Element | null;
      const pointEl = target?.closest?.('[data-point-id]') as Element | null;
      const cellEl = target?.closest?.('[data-cell-key]') as Element | null;
      const rect = wrap.getBoundingClientRect();
      const px = e.clientX - rect.left + 16;
      const py = e.clientY - rect.top + 16;

      if (pointEl) {
        const id = pointEl.getAttribute('data-point-id')!;
        const a = result.assignments.find((x) => x.point.id === id);
        if (a) {
          const dest = a.countedCell?.key ?? a.centerCell?.key ?? '网格外';
          setTooltip({
            x: Math.min(px, rect.width - 280),
            y: Math.min(py, rect.height - 120),
            content: (
              <div>
                <div><b>{a.point.id}</b> · {boundaryShort(a.boundary)}</div>
                <div>归属格: {dest === '网格外' ? '网格外(不计格)' : cellLabel(dest)}</div>
                {a.dualBoundary && <div style={{ color: '#ff8a8a' }}>⚠ 双压点: 样片外框 × 格线, 按规则唯一归属</div>}
                {result.convention === 'whole' && !a.counted && a.wholeReason && (
                  <div style={{ color: '#ffc46b' }}>整圆口径: 未计入(跨格)</div>
                )}
              </div>
            ),
          });
          return;
        }
      }
      if (cellEl) {
        const key = cellEl.getAttribute('data-cell-key')!;
        const c = result.cells.get(key);
        if (c) {
          const status =
            c.status === 'excluded' ? '未观察(勾除)' : c.status === 'out-of-range' ? '超出范围' : `观察到 ${c.count} 颗`;
          setTooltip({
            x: Math.min(px, rect.width - 260),
            y: Math.min(py, rect.height - 90),
            content: (
              <div>
                <div><b>{cellLabel(c)}</b> <span style={{ color: '#bbb' }}>({c.key})</span></div>
                <div>状态: {status}</div>
                {tool === 'exclude' && <div style={{ color: '#ffc46b' }}>点击{store.excluded.has(key) ? '取消勾除' : '勾为破损'}</div>}
              </div>
            ),
          });
          return;
        }
      }
      setTooltip(null);
    },
    [result, tool, store.excluded],
  );

  const onPointerDown = (e: React.PointerEvent<SVGSVGElement>) => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    const target = e.target as Element;
    const cellEl = target.closest?.('[data-cell-key]') as Element | null;
    const pointEl = target.closest?.('[data-point-id]') as Element | null;
    const vb = clientToViewBox(e.clientX, e.clientY);
    const v = viewRef.current;
    const scene = { x: (vb.x - v.x) / v.k, y: (vb.y - v.y) / v.k };

    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      /* 某些环境不支持 capture */
    }

    if (pointEl) {
      dragRef.current = {
        kind: 'point',
        pointerId: e.pointerId,
        startClientX: e.clientX,
        startClientY: e.clientY,
        moved: false,
        pointId: pointEl.getAttribute('data-point-id')!,
      };
      return;
    }

    if (cellEl) {
      const key = cellEl.getAttribute('data-cell-key') as CellKey;
      if (tool === 'exclude') {
        const willExclude = !store.excluded.has(key);
        store.setExcludedKeys([key], willExclude);
        dragRef.current = {
          kind: 'paint',
          pointerId: e.pointerId,
          startClientX: e.clientX,
          startClientY: e.clientY,
          moved: false,
          key,
          paintValue: willExclude,
          lastPaintKey: key,
        };
      } else {
        dragRef.current = {
          kind: 'grid',
          pointerId: e.pointerId,
          startClientX: e.clientX,
          startClientY: e.clientY,
          moved: false,
          key,
          startScene: scene,
          startGrid: { ox: grid.ox, oy: grid.oy },
        };
      }
      setDragging(true);
      return;
    }

    dragRef.current = {
      kind: 'pan',
      pointerId: e.pointerId,
      startClientX: e.clientX,
      startClientY: e.clientY,
      moved: false,
      startView: { ...v },
    };
    setDragging(true);
    setTooltip(null);
  };

  const onPointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    const d = dragRef.current;
    if (!d) {
      if (e.pointerType === 'mouse') showTooltipFor(e);
      return;
    }
    const dx = e.clientX - d.startClientX;
    const dy = e.clientY - d.startClientY;
    if (Math.hypot(dx, dy) > 4) d.moved = true;

    if (d.kind === 'pan' && d.startView) {
      const ctm = svgRef.current?.getScreenCTM();
      const sx = ctm?.a || 1;
      const sy = ctm?.d || sx;
      setView({
        k: d.startView.k,
        x: d.startView.x + dx / sx,
        y: d.startView.y + dy / sy,
      });
    } else if (d.kind === 'grid' && d.startScene && d.startGrid) {
      const sceneNow = clientToScene(e.clientX, e.clientY);
      const ox = d.startGrid.ox + (sceneNow.x - d.startScene.x);
      const oy = d.startGrid.oy + (sceneNow.y - d.startScene.y);
      store.patchGrid({ ox: Math.round(ox * 10) / 10, oy: Math.round(oy * 10) / 10 });
    } else if (d.kind === 'paint' && d.paintValue !== undefined) {
      const el = document.elementFromPoint(e.clientX, e.clientY)?.closest?.('[data-cell-key]') as Element | null;
      const key = el?.getAttribute('data-cell-key') as CellKey | null;
      if (key && key !== d.lastPaintKey) {
        d.lastPaintKey = key;
        store.setExcludedKeys([key], d.paintValue);
      }
    }
  };

  const endDrag = (e: React.PointerEvent<SVGSVGElement>) => {
    const d = dragRef.current;
    dragRef.current = null;
    setDragging(false);
    if (!d) return;
    if (!d.moved) {
      if (d.kind === 'grid' && d.key) store.selectCell(d.key);
      if (d.kind === 'point' && d.pointId) store.selectPoint(d.pointId);
      if (d.kind === 'paint' && d.key) store.selectCell(d.key);
    }
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      /* ignore */
    }
  };

  // 键盘微调(舞台容器聚焦时)
  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const step = e.shiftKey ? 10 : 1;
    let handled = true;
    switch (e.key) {
      case 'ArrowLeft':
        store.patchGrid({ ox: grid.ox - step });
        break;
      case 'ArrowRight':
        store.patchGrid({ ox: grid.ox + step });
        break;
      case 'ArrowUp':
        store.patchGrid({ oy: grid.oy - step });
        break;
      case 'ArrowDown':
        store.patchGrid({ oy: grid.oy + step });
        break;
      case '+':
      case '=':
        zoomBy(1.2);
        break;
      case '-':
        zoomBy(1 / 1.2);
        break;
      case '0':
        resetView();
        break;
      default:
        handled = false;
    }
    if (handled) e.preventDefault();
  };

  return (
    <section className="panel stage-card">
      <div className="stage-toolbar">
        <div className="tool-group" role="group" aria-label="工具">
          <button className={tool === 'navigate' ? 'active' : ''} onClick={() => store.setTool('navigate')} title="查看/拖动网格">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2"><path d="M5 3l14 8-6 1.5L10 19z" /></svg>
            查看 · 拖网格
          </button>
          <button className={tool === 'exclude' ? 'active' : ''} onClick={() => store.setTool('exclude')} title="点击或拖过格子勾为破损">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2"><path d="M4 20l10-10M14 4l6 6M9 15l-4 1-1-4" /></svg>
            勾除破损格
          </button>
        </div>
        <div className="zoom-group" role="group" aria-label="视图缩放">
          <button onClick={() => zoomBy(1 / 1.25)} aria-label="缩小">−</button>
          <span className="zoom-label">{Math.round(view.k * 100)}%</span>
          <button onClick={() => zoomBy(1.25)} aria-label="放大">+</button>
          <button onClick={resetView} title="适应全图 (快捷键 0)" aria-label="适应全图" style={{ width: 40 }}>
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" /></svg>
          </button>
        </div>
        <button className={`btn sm ${showAllIds ? 'primary' : ''}`} onClick={() => store.setShowAllIds(!showAllIds)}>
          {showAllIds ? '编号: 全部' : '编号: 仅边界点'}
        </button>
        <span className="stage-hint" style={{ marginLeft: 'auto' }}>
          拖格移动网格 · 拖空白平移 · 滚轮缩放 · <span className="kbd">←↑→↓</span> 微调
        </span>
      </div>

      <div className="rule-strip" role="note">
        <span className="rs-icon">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
            <path d="M12 3l9 5-9 5-9-5 9-5z" /><path d="M3 13l9 5 9-5" />
          </svg>
        </span>
        <span>
          <b>压线圆心只归一格：</b>压公共竖线→右格，压公共横线→下格，压公共角→右下格，压网格外框→相邻内侧格。
          双压点 <b>P007</b>（样片外框×格线）→ <b>C6·R7</b>。
        </span>
        <button className="btn sm rs-more" onClick={() => setRulesOpen(true)}>完整规则</button>
      </div>

      <div
        ref={wrapRef}
        className={`stage-wrap ${tool === 'exclude' ? 'tool-exclude' : ''} ${dragging ? 'is-dragging' : ''}`}
        tabIndex={0}
        onKeyDown={onKeyDown}
        aria-label="圆点格计数地图, 可平移旋转方格"
      >
        <svg
          ref={svgRef}
          viewBox={`0 0 ${sample.width} ${sample.height}`}
          preserveAspectRatio="xMidYMid meet"
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
          onPointerLeave={() => setTooltip(null)}
        >
          <rect x={-4000} y={-4000} width={9000} height={9000} fill="transparent" pointerEvents="all" />
          <g transform={`translate(${view.x} ${view.y}) scale(${view.k})`}>
            <MapLayers
              sample={sample}
              result={result}
              selectedKey={selectedKey}
              selectedPointId={selectedPointId}
              focusPointId={focusPointId}
              showAllIds={showAllIds}
              idPrefix="stage"
            />
          </g>
        </svg>

        {/* 常驻图例 */}
        <div
          style={{
            position: 'absolute', left: 10, bottom: 10, display: 'flex', gap: 12, flexWrap: 'wrap',
            background: 'rgba(252,252,251,0.92)', border: '1px solid var(--hairline)', borderRadius: 10,
            padding: '7px 11px', fontSize: 11.5, color: '#52514e', pointerEvents: 'none', maxWidth: '70%',
            boxShadow: '0 2px 10px rgba(0,0,0,0.08)',
          }}
        >
          <span className="li" style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
            <span style={{ width: 12, height: 12, borderRadius: '50%', background: MAP_COLORS.dot }} /> 圆点
          </span>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
            <span style={{ width: 12, height: 12, borderRadius: '50%', border: `2.5px solid ${MAP_COLORS.boundaryRing}` }} /> 压格线/角
          </span>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
            <span style={{ width: 12, height: 12, borderRadius: '50%', border: `2.5px solid ${MAP_COLORS.dualRing}` }} /> 外框×格线双压
          </span>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
            <span style={{ width: 12, height: 12, borderRadius: 3, background: MAP_COLORS.excludedFill, border: `1px solid ${MAP_COLORS.excludedHatch}` }} /> 未观察
          </span>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
            <span style={{ width: 12, height: 12, borderRadius: 3, background: MAP_COLORS.outFill, border: `1px solid ${MAP_COLORS.outDot}` }} /> 超出范围
          </span>
        </div>

        {tooltip && (
          <div className="tooltip-box" style={{ left: tooltip.x, top: tooltip.y }}>
            {tooltip.content}
          </div>
        )}
      </div>

      {rulesOpen && (
        <div className="modal-overlay" onClick={() => setRulesOpen(false)} role="dialog" aria-modal="true" aria-label="计数规则">
          <div className="modal-card" onClick={(e) => e.stopPropagation()}>
            <button className="modal-close" onClick={() => setRulesOpen(false)} aria-label="关闭规则">✕</button>
            <h2 style={{ margin: 0, fontSize: 18 }}>计数与归属规则</h2>
            <p className="stage-hint" style={{ marginTop: 4 }}>
              本页所有计数、对比归因与导出清单都按以下固定规则计算；规则版本 tie-rule-v1 会写入导出的格图元数据。
            </p>
            <RulesCard />
          </div>
        </div>
      )}
    </section>
  );
}
