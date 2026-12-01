import { useMemo, useState } from 'react';
import { BOARDS, getBoard } from './data/boards';
import type { NodePath, ValveStates } from './types';
import { wetEdges, wetNodes } from './engine/graph';
import { useValveBoard } from './hooks/useValveBoard';
import { BoardCanvas } from './components/BoardCanvas';
import { OutletPanel } from './components/OutletPanel';
import { RepairPanel } from './components/RepairPanel';
import { DiffPanel } from './components/DiffPanel';
import { ExercisesPanel } from './components/ExercisesPanel';

function BoardView({ boardId }: { boardId: string }) {
  const board = getBoard(boardId);
  const vb = useValveBoard(board);
  const [activePath, setActivePath] = useState<NodePath | null>(null);

  const wet = useMemo(() => wetNodes(board, vb.states), [board, vb.states]);
  const wetEdge = useMemo(() => wetEdges(board, vb.states, wet), [board, vb.states, wet]);

  const outletSourceMap = useMemo(() => {
    const map: Record<string, string[]> = {};
    for (const [id, a] of Object.entries(vb.analysis.outlets) as [string, (typeof vb.analysis.outlets)[string]][])
      map[id] = a.reachableSources;
    return map;
  }, [vb.analysis]);

  // 高亮路径 → 节点与管段
  const pathNodeIds = useMemo(() => new Set(activePath ?? []), [activePath]);
  const pathEdgeIds = useMemo(() => {
    if (!activePath) return new Set<string>();
    const ids = new Set<string>();
    for (let i = 0; i < activePath.length - 1; i++) {
      const a = activePath[i];
      const b = activePath[i + 1];
      const edge = board.edges.find(
        (e) =>
          (e.a === a && e.b === b) ||
          (e.a === b && e.b === a),
      );
      if (edge) ids.add(edge.id);
    }
    return ids;
  }, [activePath, board]);

  const startExercise = (setup: Record<string, ValveStates[string]>, outletId: string) => {
    vb.applyPreset(setup);
    vb.clearSnapshot();
    setActivePath(null);
    // applyPreset 内部更新状态；出口选择直接生效
    vb.selectOutlet(outletId);
  };

  return (
    <div className="board-view">
      <header className="board-header">
        <div>
          <h1>{board.name}</h1>
          <p className="board-desc">{board.description}</p>
        </div>
        <div className="header-actions">
          <button className="ghost-btn" onClick={vb.undo} disabled={!vb.canUndo}>
            ↩ 撤销（阀位与检查一起还原）
          </button>
          <button className="ghost-btn" onClick={vb.resetAll}>
            重置本板
          </button>
        </div>
      </header>

      <div className="preset-row">
        <span className="preset-label">内置工况：</span>
        {board.presets.map((p) => (
          <button
            key={p.id}
            className="preset-btn"
            title={p.brief}
            onClick={() => {
              vb.applyPreset(p.valves);
              setActivePath(null);
            }}
          >
            {p.title}
          </button>
        ))}
      </div>

      <div className="main-grid">
        <div className="canvas-wrap">
          <BoardCanvas
            board={board}
            states={vb.states}
            locked={vb.locked}
            wet={wet}
            wetEdge={wetEdge}
            selectedOutlet={vb.selectedOutlet}
            highlightNode={vb.highlightNode}
            pathEdgeIds={pathEdgeIds}
            pathNodeIds={pathNodeIds}
            outletSourceMap={outletSourceMap}
            onToggleValve={vb.toggleValve}
            onToggleLock={vb.toggleLock}
            onSelectOutlet={(id) => {
              vb.selectOutlet(id);
              setActivePath(null);
            }}
            onFocusNode={vb.focusNode}
          />
          {activePath && (
            <button className="ghost-btn clear-path" onClick={() => setActivePath(null)}>
              清除路径高亮
            </button>
          )}
          <ul className="legend">
            <li><i className="lg lg-pipe-wet" /> 通水管段</li>
            <li><i className="lg lg-pipe-dry" /> 无水/断开管段</li>
            <li><i className="lg lg-path" /> 选中的倒查路径</li>
          </ul>
        </div>

        <aside className="side-col">
          <OutletPanel
            board={board}
            analysis={vb.analysis}
            selectedOutlet={vb.selectedOutlet}
            onSelectOutlet={(id) => {
              vb.selectOutlet(id);
              setActivePath(null);
            }}
            onHoverNode={vb.focusNode}
            onShowPath={setActivePath}
            activePathNodeIds={pathNodeIds}
          />
          <RepairPanel
            board={board}
            states={vb.states}
            locked={vb.locked}
            result={vb.repairResult}
            onToggleLock={vb.toggleLock}
            onSolve={(target, isolated) => vb.setRepairReq({ target, isolated })}
            onApply={(changes) => {
              vb.applyChanges(changes);
              setActivePath(null);
            }}
            onHoverNode={vb.focusNode}
          />
        </aside>
      </div>

      <div className="bottom-grid">
        <DiffPanel
          board={board}
          diff={vb.diff}
          hasSnapshot={vb.before !== null}
          onCapture={vb.captureBefore}
          onClear={vb.clearSnapshot}
        />
        <ExercisesPanel board={board} onStart={startExercise} />
      </div>
    </div>
  );
}

export default function App() {
  const [boardId, setBoardId] = useState(BOARDS[0].id);
  return (
    <div className="app">
      <nav className="tab-bar">
        {BOARDS.map((b) => (
          <button
            key={b.id}
            className={`tab ${boardId === b.id ? 'tab-active' : ''}`}
            onClick={() => setBoardId(b.id)}
          >
            {b.name}
          </button>
        ))}
      </nav>
      {/* key 切换让每块板拥有独立的阀位与检查状态 */}
      <BoardView key={boardId} boardId={boardId} />
    </div>
  );
}
