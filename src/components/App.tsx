import { useMemo, useState } from 'react';
import { StripCanvas } from './StripCanvas';
import { DemandPanel, StripManager } from './Panels';
import { CutPanel, GapReportPanel } from './CutPanel';
import { usePlanner } from '../lib/usePlanner';
import { fmt } from '../lib/geometry';

export function App() {
  const { state, dispatch, derived, typeColors } = usePlanner();
  const [selectedTypeId, setSelectedTypeId] = useState<string | null>(state.types[0]?.id ?? null);
  const [highlight, setHighlight] = useState<{ stripId: string; pos: number } | null>(null);

  const typeById = useMemo(() => new Map(state.types.map((t) => [t.id, t])), [state.types]);
  const stripById = useMemo(() => new Map(state.strips.map((s) => [s.id, s])), [state.strips]);

  const typeColor = (id: string) => {
    const idx = state.types.findIndex((t) => t.id === id);
    return typeColors[idx % typeColors.length];
  };
  const typeName = (id: string) => typeById.get(id)?.name ?? id;
  const stripName = (id: string) => stripById.get(id)?.name ?? id;

  const unfilled = state.lastAutoReport?.unfilled ?? [];
  const demos = state.lastAutoReport?.demos ?? [];
  const demoStripIds = new Set(demos.map((d) => d.stripId));

  const totalNeed = state.types.reduce((n, t) => n + t.qty, 0);
  const totalPlaced = state.placements.length;
  const overTypes = state.types.filter((t) => (derived.counts[t.id] ?? 0) > t.qty);

  return (
    <div className="app">
      <div className="app-header">
        <h1>直条排料工具</h1>
        <span className="sub">课堂长纸条 · 自定义段长 · 切口共刀 · 本地运行不上传</span>
      </div>

      <div className="toolbar">
        <button
          className="primary"
          onClick={() => dispatch({ type: 'autoPlan' })}
          title="保留所有已摆放段（含钉住的），只往空档补段"
        >
          ▶ 按剩余需求试排
        </button>
        <button onClick={() => dispatch({ type: 'undo' })} disabled={state.past.length === 0}>
          ↶ 撤销（回到上一次可用排法，剩 {state.past.length} 步）
        </button>
        <button
          className="ghost"
          onClick={() => dispatch({ type: 'loadDemo', demo: 'default' })}
          title="载入可完整排下的标准示例"
        >
          示例：完整排料
        </button>
        <button
          className="ghost"
          onClick={() => dispatch({ type: 'loadDemo', demo: 'fragment' })}
          title="载入总量够但被缺口切碎、凑不齐的演示场景"
        >
          示例：凑不齐（碎片演示）
        </button>
        {state.lastAutoReport && (
          <span className="pill idle">
            上次试排：新增 {state.lastAutoReport.added} 段
            {state.lastAutoReport.unfilled.length > 0
              ? `，仍缺 ${state.lastAutoReport.unfilled.reduce((n, u) => n + u.qty, 0)} 段`
              : '，全部满足'}
          </span>
        )}
      </div>

      <div className="layout">
        <div>
          <div className="panel">
            <h2>
              纸条排料图
              <span className="tag">
                已摆 {totalPlaced} / 需求 {totalNeed} 段
                {overTypes.length > 0 && (
                  <span style={{ color: 'var(--warn)', marginLeft: 8 }}>
                    ⚠ {overTypes.map((t) => `「${t.name}」超出需求`).join('，')}
                  </span>
                )}
              </span>
            </h2>
            {state.strips.map((strip) => (
              <div
                key={strip.id}
                id={`strip-card-${strip.id}`}
                className={`strip-card ${demoStripIds.has(strip.id) ? 'demo-hit' : ''}`}
              >
                <div className="strip-head">
                  <span className="name">{strip.name}</span>
                  <span className="meta">
                    总长 {fmt(strip.length)}
                    {strip.blocked.length > 0 &&
                      ` · 不可用 ${strip.blocked.map((z) => `${fmt(z.start)}~${fmt(z.end)}`).join('、')}`}
                  </span>
                  <span className="meta">
                    已摆 {state.placements.filter((p) => p.stripId === strip.id).length} 段 · 钉住{' '}
                    {state.placements.filter((p) => p.stripId === strip.id && p.pinned).length}
                  </span>
                </div>
                <StripCanvas
                  strip={strip}
                  placements={state.placements}
                  gaps={derived.gaps}
                  types={state.types}
                  kerf={state.kerf}
                  selectedTypeId={selectedTypeId}
                  typeColor={typeColor}
                  typeName={typeName}
                  highlightDemo={demoStripIds.has(strip.id)}
                  highlightCutPos={
                    highlight?.stripId === strip.id ? highlight.pos : null
                  }
                  onPlace={(c) => dispatch({ type: 'place', candidate: c })}
                  onRemove={(id) => dispatch({ type: 'removePlacement', id })}
                  onTogglePin={(id) => dispatch({ type: 'togglePin', id })}
                />
              </div>
            ))}
            <div className="legend">
              <span>
                <span className="dot" style={{ background: '#57504a' }} />
                不可用区间（刻过编号的位置）
              </span>
              <span>
                <span className="dot" style={{ background: 'var(--accent)' }} />
                悬停空档 → 显示吸附预览与切口位置，点击摆入
              </span>
              <span>
                <span className="dot" style={{ background: '#c9962e' }} />
                段上「定」可钉住位置，试排不会移动
              </span>
            </div>
          </div>

          <GapReportPanel
            cutLists={derived.cutLists}
            gapReport={derived.gapReport}
            unfilled={unfilled}
            demos={demos}
            typeName={typeName}
            stripName={stripName}
            highlight={highlight}
            onHighlight={setHighlight}
          />
        </div>

        <div>
          <DemandPanel
            types={state.types}
            placed={derived.counts}
            colors={typeColors}
            selectedTypeId={selectedTypeId}
            onSelect={setSelectedTypeId}
            onChange={(index, patch) => dispatch({ type: 'setType', index, patch })}
          />
          <StripManager
            strips={state.strips}
            kerf={state.kerf}
            onKerf={(k) => dispatch({ type: 'setKerf', kerf: k })}
            onAddStrip={() => dispatch({ type: 'addStrip' })}
            onRemoveStrip={(id) => dispatch({ type: 'removeStrip', stripId: id })}
            onLength={(id, length) => dispatch({ type: 'setStripLength', stripId: id, length })}
            onRename={(id, name) => dispatch({ type: 'renameStrip', stripId: id, name })}
            onAddBlocked={(id, start, end) => dispatch({ type: 'addBlocked', stripId: id, start, end })}
            onRemoveBlocked={(stripId, zoneId) => dispatch({ type: 'removeBlocked', stripId, zoneId })}
          />
          <CutPanel
            cutLists={derived.cutLists}
            gapReport={derived.gapReport}
            unfilled={unfilled}
            demos={demos}
            typeName={typeName}
            stripName={stripName}
            highlight={highlight}
            onHighlight={setHighlight}
          />
        </div>
      </div>
    </div>
  );
}
