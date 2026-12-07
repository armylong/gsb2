import { useMemo } from 'react';
import { useReview } from '../state/store';
import { getSample } from '../core/samples';
import { MapLayers } from './MapLayers';
import { heatMaxOf } from '../core/colors';
import type { PointTrace } from '../core/diff';
import type { CellKey, CellResult } from '../core/types';

const CAUSE_META: Record<string, { cls: string; label: string; icon: string }> = {
  grid: { cls: 'grid', label: '网格变了', icon: '⊞' },
  convention: { cls: 'convention', label: '计数口径变了', icon: '◎' },
  exclusion: { cls: 'exclusion', label: '排除区变了', icon: '✕' },
  scope: { cls: 'scope', label: '范围状态变了', icon: '▱' },
  dims: { cls: 'dims', label: '行列数变了', icon: '▦' },
};

function statusShort(c: CellResult | null | undefined): string {
  if (!c) return '不存在';
  if (c.status === 'excluded') return '未观察';
  if (c.status === 'out-of-range') return '超出范围';
  return `${c.count} 颗`;
}

function CauseTag({ cause }: { cause: string }) {
  const meta = CAUSE_META[cause];
  if (!meta) return null;
  return <span className={`tag-mini ${cause === 'grid' ? 'line' : cause === 'exclusion' ? 'dual' : 'frame'}`}>{meta.label}</span>;
}

function MoveItem({ trace, kind }: { trace: PointTrace; kind: 'enter' | 'leave' }) {
  const store = useReview();
  return (
    <div className="move-item">
      <div className="mi-top">
        <button className="pid-link" onClick={() => store.locatePoint(trace.pointId)} title="回到工作台定位该点">
          {trace.pointId}
        </button>
        {trace.causes.map((c) => (
          <CauseTag key={c} cause={c} />
        ))}
        <span className="stage-hint" style={{ marginLeft: 'auto' }}>
          {kind === 'enter' ? 'B 计入 / A 未计入' : 'A 计入 / B 未计入'}
        </span>
      </div>
      <div className="mi-detail">{trace.detail}</div>
    </div>
  );
}

function CellDiffDetail({ diffKey }: { diffKey: CellKey }) {
  const store = useReview();
  const diff = store.compare?.diffs.get(diffKey);
  if (!diff) return <div className="empty-note">选择一个格查看进出点。</div>;

  const deltaText =
    diff.delta === null ? '—' : diff.delta > 0 ? `+${diff.delta}` : String(diff.delta);
  const deltaCls = diff.delta === null || diff.delta === 0 ? 'delta-flat' : diff.delta > 0 ? 'delta-up' : 'delta-down';

  return (
    <section className="panel diff-detail" style={{ padding: 16 }}>
      <div className="inspector-head">
        <div>
          <h3>{diff.label} <span className="stage-hint" style={{ fontFamily: 'var(--font-mono)' }}>({diff.key})</span></h3>
          <div className="stage-hint" style={{ marginTop: 2 }}>
            基准 A：<b>{statusShort(diff.aCell)}</b> ｜ 当前 B：<b>{statusShort(diff.bCell)}</b>
          </div>
        </div>
        <span className={`delta-pill ${deltaCls}`} style={{ fontSize: 15, padding: '5px 14px' }}>
          Δ {deltaText}
        </span>
      </div>

      <div className="btn-row">
        <button className="btn sm" onClick={() => { store.selectCell(diff.key); store.setTab('workbench'); }}>
          在工作台地图中查看此格 →
        </button>
        <button className="btn sm" onClick={() => store.locatePoint(diff.entering[0]?.pointId ?? diff.leaving[0]?.pointId ?? '')}
          disabled={diff.entering.length + diff.leaving.length === 0}>
          定位第一个变化点
        </button>
      </div>

      {diff.causes.length > 0 ? (
        <div className="cause-chips">
          {diff.causes.map((c) => (
            <span key={c.cause} className={`cause-chip ${CAUSE_META[c.cause]?.cls ?? ''}`} title={c.evidence}>
              <span>{CAUSE_META[c.cause]?.icon}</span>
              {c.label}
              <span style={{ fontWeight: 500, opacity: 0.85, fontSize: 11.5 }}>{c.evidence}</span>
            </span>
          ))}
        </div>
      ) : (
        <div className="empty-note" style={{ padding: 12 }}>两次计数的配置与本格结果完全一致。</div>
      )}

      <div className="move-columns">
        <div className="move-col enter">
          <h4>
            <span style={{ width: 9, height: 9, borderRadius: '50%', background: '#1baf7a', display: 'inline-block' }} />
            进入此格的点（{diff.entering.length}）
          </h4>
          {diff.entering.length === 0 ? <div className="stage-hint">无</div> : diff.entering.map((t) => <MoveItem key={t.pointId} trace={t} kind="enter" />)}
        </div>
        <div className="move-col leave">
          <h4>
            <span style={{ width: 9, height: 9, borderRadius: '50%', background: '#eb6834', display: 'inline-block' }} />
            离开此格的点（{diff.leaving.length}）
          </h4>
          {diff.leaving.length === 0 ? <div className="stage-hint">无</div> : diff.leaving.map((t) => <MoveItem key={t.pointId} trace={t} kind="leave" />)}
        </div>
      </div>
      <p className="stage-hint" style={{ margin: 0 }}>
        点编号均可点击回到工作台并放大定位；归因标签来自反事实比对（固定其中一次的网格/口径），
        因此同一枚点可能同时带「网格」与「口径」标签。
      </p>
    </section>
  );
}

function CompareMapCard({ side }: { side: 'A' | 'B' }) {
  const store = useReview();
  const isA = side === 'A';
  const result = isA ? store.resultA! : store.result;
  // A 用快照所属样片的坐标; 正常流程中两次计数是同一份样片。
  const mapSample = isA && store.snapshotA ? getSample(store.snapshotA.sampleId) : store.sample;
  const heatMax = useMemo(() => {
    if (!store.resultA) return 1;
    return Math.max(heatMaxOf([...store.resultA.cells.values()]), heatMaxOf([...store.result.cells.values()]));
  }, [store.resultA, store.result]);
  const activeKey = store.compareKey ?? store.compare?.topKey ?? null;
  const snap = store.snapshotA;

  return (
    <section className="compare-map-card">
      <div className="compare-map-head">
        <span className={`map-side-pill ${isA ? 'map-side-a' : 'map-side-b'}`}>
          {isA ? 'A · 基准（冻结）' : 'B · 当前（实时）'}
        </span>
        <h3>{isA ? snap?.label ?? '基准 A' : '当前工作台状态'}</h3>
        <span className="stage-hint" style={{ marginLeft: 'auto' }}>
          {result.convention === 'center' ? '圆心口径' : '整圆口径'} · {result.grid.cols}×{result.grid.rows} · 格距 {result.grid.cell} · 旋转 {result.grid.angleDeg}°
        </span>
      </div>
      <div className="compare-map-body">
        <svg viewBox={`0 0 ${mapSample.width} ${mapSample.height}`} preserveAspectRatio="xMidYMid meet" role="img"
          aria-label={isA ? '基准 A 计数地图' : '当前 B 计数地图'}>
          <MapLayers
            sample={mapSample}
            result={result}
            heatMax={heatMax}
            highlightKey={activeKey}
            showHeaders={false}
            idPrefix={`cmp-${side}`}
            onCellClick={(key) => store.setCompareKey(key)}
            onPointClick={(id) => store.locatePoint(id)}
          />
        </svg>
      </div>
      <div className="compare-map-foot">
        <span>计入点 <b>{result.totals.countedPoints}</b> / {result.totals.pointCount}</span>
        <span>未观察格 {result.totals.excludedCells}</span>
        <span>超出范围格 {result.totals.outOfRangeCells}</span>
        <span>0 颗格 {result.totals.observedZeroCells}</span>
        <span style={{ marginLeft: 'auto' }}>点击任意格选择对比格号；两图中蓝框是同一格号</span>
      </div>
      {!isA && (
        <div className="compare-map-foot" style={{ borderTop: 'none', paddingTop: 0 }}>
          {store.compare?.configChanged.grid && <span className="cause-chip grid" style={{ padding: '2px 9px', fontSize: 11.5 }}>网格参数不同</span>}
          {store.compare?.configChanged.convention && <span className="cause-chip convention" style={{ padding: '2px 9px', fontSize: 11.5 }}>口径不同</span>}
          {store.compare?.configChanged.exclusion && <span className="cause-chip exclusion" style={{ padding: '2px 9px', fontSize: 11.5 }}>排除区不同</span>}
        </div>
      )}
    </section>
  );
}

export function CompareView() {
  const store = useReview();

  if (!store.snapshotA || !store.compare || !store.resultA) {
    return (
      <div className="compare-page">
        <div className="empty-state">
          <svg width="44" height="44" viewBox="0 0 24 24" fill="none" stroke="var(--blue)" strokeWidth="1.6">
            <rect x="3" y="4" width="18" height="16" rx="2" /><path d="M3 10h18M9 4v16" />
          </svg>
          <h3>还没有可对比的两次计数</h3>
          <p style={{ margin: 0, maxWidth: 560 }}>
            先在工作台调好第一份网格/口径/排除，点「把当前存为基准 A」；再改动网格、口径或勾除区，
            右侧 B 会实时更新。也可以直接载入一键演示，查看自动制造的三类差异。
          </p>
          <div className="btn-row" style={{ justifyContent: 'center' }}>
            <button className="btn primary" onClick={() => store.pinCurrentAsA()}>把当前状态存为基准 A</button>
            <button className="btn" onClick={store.loadDemoCompare}>载入演示对比</button>
          </div>
        </div>
      </div>
    );
  }

  const sampleMismatch = store.snapshotA.sampleId !== store.sampleId;
  const changedRows = store.compare.ranking.filter((r) => r.score > 0 && r.reason !== '计数相同');
  const activeKey = (store.compareKey && store.compare.diffs.has(store.compareKey) ? store.compareKey : store.compare.topKey) as CellKey;

  return (
    <div className="compare-page">
      <div className="compare-intro">
        <div style={{ minWidth: 0 }}>
          <h2 style={{ margin: 0, fontSize: 17 }}>两次计数并排复核</h2>
          <div className="stage-hint" style={{ marginTop: 2 }}>
            A 为冻结基准（{store.snapshotA.label}），B 为工作台实时状态；格号 `列,行` 是稳定身份，缩放/移动都不改变同一格。
          </div>
        </div>
        <div className="header-spacer" />
        <button className="btn sm" onClick={() => store.pinCurrentAsA('基准 A · 已用当前状态刷新')}>用当前刷新 A</button>
        <button className="btn sm" onClick={store.loadDemoCompare}>重置为演示对比</button>
        <button className="btn sm danger-ghost" onClick={store.clearSnapshotA}>清除 A</button>
      </div>

      {sampleMismatch && (
        <div className="cause-chip exclusion" style={{ alignSelf: 'flex-start', padding: '10px 14px' }}>
          ⚠ 基准 A 来自另一份样片（{store.snapshotA.sampleId}），对比要求同一份点位样本；请切回同样片或重新存 A。
        </div>
      )}

      <div className="compare-layout">
        <CompareMapCard side="A" />
        <CompareMapCard side="B" />
      </div>

      <div className="compare-bottom">
        <section className="panel diff-ranking" style={{ padding: 6 }}>
          <div style={{ padding: '10px 12px 6px', fontWeight: 800, fontSize: 13.5, display: 'flex', justifyContent: 'space-between' }}>
            变化最大的格子
            <span className="stage-hint">{changedRows.length} 格有变化</span>
          </div>
          {changedRows.length === 0 ? (
            <div className="empty-note" style={{ margin: 10 }}>两次计数完全一致，没有变化格。</div>
          ) : (
            changedRows.slice(0, 120).map((row) => {
              const d = store.compare!.diffs.get(row.key)!;
              const deltaCls = d.delta === null || d.delta === 0 ? 'delta-flat' : d.delta > 0 ? 'delta-up' : 'delta-down';
              const deltaTxt = d.delta === null ? '状态' : d.delta > 0 ? `+${d.delta}` : String(d.delta);
              return (
                <button
                  key={row.key}
                  className={`diff-row ${activeKey === row.key ? 'active' : ''}`}
                  onClick={() => store.setCompareKey(row.key)}
                >
                  <span>
                    <span className="dk">{cellShort(row.key)}</span>
                    <span className="dr" style={{ display: 'block' }}>{row.reason}</span>
                  </span>
                  <span className="stage-hint" style={{ fontSize: 11.5, textAlign: 'right' }}>
                    {statusShort(d.aCell)} → {statusShort(d.bCell)}
                  </span>
                  <span className={`delta-pill ${deltaCls}`}>{deltaTxt}</span>
                </button>
              );
            })
          )}
        </section>

        <CellDiffDetail diffKey={activeKey} />
      </div>
    </div>
  );
}

function cellShort(key: CellKey): string {
  const [c, r] = key.split(',').map(Number);
  return `C${c + 1}·R${r + 1}`;
}
