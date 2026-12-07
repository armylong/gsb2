import { useMemo, useState } from 'react';
import { useReview } from '../state/store';
import { heatStyle, heatMaxOf, MAP_COLORS } from '../core/colors';
import { cellLabel, cellShortLabel, type PointAssignment } from '../core/types';

function StatusBadge({ status, count }: { status: string; count?: number }) {
  if (status === 'excluded') return <span className="badge excluded">● 未观察 · 勾除</span>;
  if (status === 'out-of-range') return <span className="badge out">● 超出范围</span>;
  if (count === 0) return <span className="badge zero">观察到 0 颗</span>;
  return <span className="badge observed">观察到 {count} 颗</span>;
}

function PointChip({ id, dual, boundary, onClick, title }: {
  id: string; dual?: boolean; boundary?: boolean; onClick: () => void; title?: string;
}) {
  const cls = dual ? 'dual' : boundary ? 'boundary' : '';
  return (
    <button className={`point-chip ${cls}`} onClick={onClick} title={title ?? `在地图中定位 ${id}`}>
      <span className="ring-dot" style={dual ? { background: MAP_COLORS.dualRing } : boundary ? { background: MAP_COLORS.boundaryRing } : undefined} />
      {id}
    </button>
  );
}

function CellInspector() {
  const store = useReview();
  const key = store.selectedKey;
  const cell = key ? store.result.cells.get(key) : undefined;

  if (!key || !cell) {
    return (
      <div className="empty-note">
        在地图或下方「结果矩阵」里点一个格子，这里会显示它的状态、计入的点编号与压线归属说明。
        <br />
        试试样片一的 <b>P007</b> 所在格 C6·R7。
      </div>
    );
  }

  const assignmentsHere = store.result.assignments.filter((a) => a.centerCell?.key === key);
  const countedSet = new Set(cell.pointIds);
  const wholeOnlyCenter = store.convention === 'whole'
    ? assignmentsHere.filter((a) => !countedSet.has(a.point.id))
    : [];
  const boundaryNotes = assignmentsHere.filter((a) => a.boundary !== 'interior');
  const isExcluded = cell.status === 'excluded';

  return (
    <>
      <div className="inspector-head">
        <div>
          <h3>{cellLabel(cell)}</h3>
          <div className="stage-hint" style={{ fontFamily: 'var(--font-mono)' }}>格号 {cell.key}（列0基,行0基）</div>
        </div>
        <StatusBadge status={cell.status} count={cell.count} />
      </div>

      <div className="btn-row">
        <button
          className={`btn sm ${isExcluded ? '' : 'danger-ghost'}`}
          onClick={() => store.toggleExcluded(key)}
        >
          {isExcluded ? '↩ 取消勾除（恢复观察）' : '✕ 勾为破损格（未观察）'}
        </button>
        <button
          className="btn sm"
          onClick={() => {
            store.setCompareKey(key);
            store.setTab('compare');
          }}
        >
          在对比中查看此格 →
        </button>
      </div>

      <div className="stat-grid">
        <div className="stat-tile accent">
          <div className="v">{cell.status === 'observed' ? cell.count : '—'}</div>
          <div className="k">当前口径计入</div>
        </div>
        <div className="stat-tile">
          <div className="v">{cell.centerPointIds.length}</div>
          <div className="k">圆心落入（口径一）</div>
        </div>
      </div>

      <div>
        <div className="section-title" style={{ fontSize: 12.5, marginBottom: 6 }}>
          计入本格的点（{cell.pointIds.length}）
        </div>
        {cell.pointIds.length === 0 ? (
          <div className="empty-note" style={{ padding: 10 }}>
            {cell.status === 'observed' ? '本格观察到 0 颗点。' : '该格当前不是已观察状态，不计入数字。'}
          </div>
        ) : (
          <div className="member-chips">
            {cell.pointIds.map((id) => {
              const a = store.result.assignments.find((x) => x.point.id === id);
              return (
                <PointChip
                  key={id}
                  id={id}
                  dual={a?.dualBoundary}
                  boundary={a && a.boundary !== 'interior'}
                  onClick={() => store.locatePoint(id)}
                  title={a?.rule}
                />
              );
            })}
          </div>
        )}
      </div>

      {wholeOnlyCenter.length > 0 && (
        <div>
          <div className="section-title" style={{ fontSize: 12.5, marginBottom: 6 }}>
            圆心在本格、但「整圆入格」口径未计入（{wholeOnlyCenter.length}）
          </div>
          <div className="member-chips">
            {wholeOnlyCenter.map((a) => (
              <PointChip
                key={a.point.id}
                id={a.point.id}
                boundary
                onClick={() => store.locatePoint(a.point.id)}
                title={a.wholeReason ?? a.rule}
              />
            ))}
          </div>
        </div>
      )}

      {boundaryNotes.length > 0 && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <div className="section-title" style={{ fontSize: 12.5 }}>压线点去处（可点编号定位）</div>
          {boundaryNotes.map((a) => (
            <div key={a.point.id} style={{ border: '1px solid var(--hairline)', borderRadius: 9, padding: '7px 10px', background: 'var(--bg-panel-2)' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                <button className="pid-link" onClick={() => store.locatePoint(a.point.id)}
                  style={{ border: 0, background: 'none', padding: 0, fontWeight: 800, color: 'var(--blue)', textDecoration: 'underline', cursor: 'pointer' }}>
                  {a.point.id}
                </button>
                {a.dualBoundary && <span className="tag-mini dual">双压·外框×格线</span>}
                {!a.dualBoundary && a.boundary !== 'interior' && <span className="tag-mini line">{boundaryLabel(a.boundary)}</span>}
                {a.frameRelation !== 'inside' && !a.dualBoundary && (
                  <span className="tag-mini frame">{frameLabel(a.frameRelation)}</span>
                )}
              </div>
              <div style={{ fontSize: 11.8, color: 'var(--ink-2)', marginTop: 3 }}>{a.rule}</div>
            </div>
          ))}
        </div>
      )}
    </>
  );
}

function boundaryLabel(b: PointAssignment['boundary']): string {
  return {
    interior: '格内',
    'vertical-line': '压公共竖线',
    'horizontal-line': '压公共横线',
    corner: '压公共角',
    'outer-line': '压外框/交点',
    'outer-corner': '压外框角',
    'outside-grid': '网格外',
  }[b];
}

function frameLabel(f: PointAssignment['frameRelation']): string {
  return {
    inside: '框内',
    'frame-line': '圆心压样片外框',
    'crosses-frame': '圆压样片外框',
    outside: '在样片框外',
  }[f];
}

function ResultMatrix() {
  const store = useReview();
  const { result } = store;
  const max = useMemo(() => heatMaxOf([...result.cells.values()]), [result]);
  const cols = result.grid.cols;

  return (
    <>
      <div className="stat-grid">
        <div className="stat-tile accent"><div className="v">{result.totals.countedPoints}</div><div className="k">当前口径计入点</div></div>
        <div className="stat-tile"><div className="v">{result.totals.pointCount}</div><div className="k">样片总点数</div></div>
        <div className="stat-tile"><div className="v">{result.totals.observedCells}</div><div className="k">已观察格</div></div>
        <div className="stat-tile warn"><div className="v">{result.totals.excludedCells}</div><div className="k">未观察(勾除)</div></div>
        <div className="stat-tile gray"><div className="v">{result.totals.outOfRangeCells}</div><div className="k">超出范围格</div></div>
        <div className="stat-tile"><div className="v">{result.totals.observedZeroCells}</div><div className="k">观察到 0 颗</div></div>
      </div>

      <div className="legend-inline">
        <span className="li"><span className="legend-swatch" style={{ background: '#fff' }} />0</span>
        <span className="li"><span className="legend-swatch" style={{ background: heatStyle(1, Math.max(max, 1)).fill }} />少</span>
        <span className="li"><span className="legend-swatch" style={{ background: heatStyle(Math.max(max, 1), Math.max(max, 1)).fill }} />多</span>
        <span className="li"><span className="legend-swatch" style={{ background: MAP_COLORS.excludedFill }} />未观察</span>
        <span className="li"><span className="legend-swatch" style={{ background: MAP_COLORS.outFill }} />超出范围</span>
      </div>

      <div className="matrix-wrap">
        <div className="matrix" style={{ gridTemplateColumns: `repeat(${cols}, minmax(0,1fr))` }} role="grid" aria-label="每格计数矩阵">
          {[...result.cells.values()].map((c) => {
            const hs = heatStyle(c.count, max);
            const cls = [
              'matrix-cell',
              store.selectedKey === c.key ? 'selected' : '',
              c.status === 'excluded' ? 'excluded' : '',
              c.status === 'out-of-range' ? 'out' : '',
            ].join(' ');
            const text = c.status === 'excluded' ? '损' : c.status === 'out-of-range' ? '外' : c.count;
            const style: React.CSSProperties | undefined =
              c.status === 'observed' ? { background: hs.fill, color: hs.text } : undefined;
            return (
              <button
                key={c.key}
                className={cls}
                style={style}
                role="gridcell"
                title={`${cellLabel(c)} (${c.key}) · ${c.status === 'observed' ? `计数 ${c.count}` : c.status === 'excluded' ? '未观察' : '超出范围'}`}
                onClick={() => store.selectCell(c.key)}
                aria-label={`${cellLabel(c)}, ${c.status === 'observed' ? `计数${c.count}` : c.status === 'excluded' ? '未观察' : '超出范围'}`}
              >
                {text}
              </button>
            );
          })}
        </div>
      </div>
      <p className="stage-hint" style={{ margin: 0 }}>
        矩阵按格号排列（列 C1…C{cols}，行 R1…R{result.grid.rows}）；颜色深浅=计数多少（与对比页共用同一色阶逻辑）。
        点格可看详情，或用「勾除」工具在地图上直接勾选。
      </p>
    </>
  );
}

type FilterKey = 'all' | 'boundary' | 'dual' | 'frame' | 'outgrid' | 'whole-miss';

const FILTERS: Array<{ key: FilterKey; label: string }> = [
  { key: 'all', label: '全部' },
  { key: 'boundary', label: '压格线/角' },
  { key: 'dual', label: '双压点' },
  { key: 'frame', label: '压样片外框' },
  { key: 'outgrid', label: '网格外' },
  { key: 'whole-miss', label: '整圆未计入' },
];

function PointLedger() {
  const store = useReview();
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<FilterKey>('all');

  const rows = useMemo(() => {
    const q = query.trim().toUpperCase();
    return store.result.assignments.filter((a) => {
      if (q && !a.point.id.toUpperCase().includes(q)) return false;
      switch (filter) {
        case 'boundary':
          return a.boundary !== 'interior' && a.boundary !== 'outside-grid';
        case 'dual':
          return a.dualBoundary;
        case 'frame':
          return a.frameRelation === 'frame-line' || a.frameRelation === 'crosses-frame';
        case 'outgrid':
          return a.boundary === 'outside-grid';
        case 'whole-miss':
          return store.convention === 'whole' && !a.counted;
        default:
          return true;
      }
    });
  }, [store.result, query, filter, store.convention]);

  return (
    <>
      <div className="search-box">
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="搜索点编号，如 P007"
          aria-label="搜索点编号"
        />
      </div>
      <div className="filter-row">
        {FILTERS.map((f) => (
          <button key={f.key} className={`filter-chip ${filter === f.key ? 'active' : ''}`} onClick={() => setFilter(f.key)}>
            {f.label}
          </button>
        ))}
      </div>
      <div style={{ overflow: 'auto', flex: 1, minHeight: 0 }}>
        <table className="point-table">
          <thead>
            <tr>
              <th>编号</th>
              <th>坐标</th>
              <th>归属格</th>
              <th>标记 / 规则</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((a) => {
              const dest = a.countedCell?.key ?? a.centerCell?.key ?? null;
              const focused = store.focusPointId === a.point.id || store.selectedPointId === a.point.id;
              return (
                <tr
                  key={a.point.id}
                  className={focused ? 'focused' : ''}
                  onClick={() => store.locatePoint(a.point.id)}
                  title="点击在地图中定位并放大"
                >
                  <td className="pid">{a.point.id}</td>
                  <td style={{ fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }}>
                    {Math.round(a.point.x)}, {Math.round(a.point.y)}
                    <div className="stage-hint" style={{ fontSize: 10.5 }}>r={a.point.r}</div>
                  </td>
                  <td style={{ whiteSpace: 'nowrap' }}>
                    {dest ? cellShortLabel(dest) : <span style={{ color: 'var(--ink-3)' }}>网格外</span>}
                    {a.cellStatus === 'excluded' && <div><span className="badge excluded" style={{ fontSize: 10 }}>未观察</span></div>}
                    {a.cellStatus === 'out-of-range' && <div><span className="badge out" style={{ fontSize: 10 }}>超出范围</span></div>}
                  </td>
                  <td>
                    {a.dualBoundary && <span className="tag-mini dual">双压</span>}
                    {a.boundary !== 'interior' && a.boundary !== 'outside-grid' && (
                      <span className="tag-mini line">{boundaryLabel(a.boundary)}</span>
                    )}
                    {a.boundary === 'outside-grid' && <span className="tag-mini outgrid">网格外</span>}
                    {(a.frameRelation === 'frame-line' || a.frameRelation === 'crosses-frame') && !a.dualBoundary && (
                      <span className="tag-mini frame">{frameLabel(a.frameRelation)}</span>
                    )}
                    {store.convention === 'whole' && !a.counted && (
                      <span className="tag-mini line">整圆未计入</span>
                    )}
                    <div style={{ fontSize: 11, color: 'var(--ink-2)', marginTop: 2, maxWidth: 220 }}>
                      {a.rule}
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {rows.length === 0 && <div className="empty-note">没有符合筛选条件的点。</div>}
      </div>
      <p className="stage-hint" style={{ margin: 0 }}>共 {rows.length} / {store.result.assignments.length} 枚点；点击任意行在地图中定位。</p>
    </>
  );
}

export function RightPanel() {
  const store = useReview();
  return (
    <aside className="panel right-panel" aria-label="复核结果">
      <div className="side-tabs" role="tablist">
        <button role="tab" aria-selected={store.sideTab === 'cell'} className={store.sideTab === 'cell' ? 'active' : ''} onClick={() => store.setSideTab('cell')}>
          选中格
        </button>
        <button role="tab" aria-selected={store.sideTab === 'table'} className={store.sideTab === 'table' ? 'active' : ''} onClick={() => store.setSideTab('table')}>
          结果矩阵
        </button>
        <button role="tab" aria-selected={store.sideTab === 'points'} className={store.sideTab === 'points' ? 'active' : ''} onClick={() => store.setSideTab('points')}>
          逐点清单
        </button>
      </div>
      <div className="side-body">
        {store.sideTab === 'cell' && <CellInspector />}
        {store.sideTab === 'table' && <ResultMatrix />}
        {store.sideTab === 'points' && <PointLedger />}
      </div>
    </aside>
  );
}
