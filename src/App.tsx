import { useEffect, useMemo, useReducer, useRef, useState } from 'react';
import type { Cell, Hinge, Item, Side } from './types';
import {
  GRIDS,
  HINGE_LABELS,
  anchorFromView,
  canonicalCell,
  getGrid,
  occupiedCells,
  sameCell,
} from './geometry';
import { reducer } from './reducer';
import { loadState, saveState } from './storage';
import { BoxPanel } from './components/BoxPanel';
import { Checklist, ItemList } from './components/Lists';
import { TransferReportView } from './components/TransferReport';

function useIsNarrow(): boolean {
  const [narrow, setNarrow] = useState<boolean>(() =>
    typeof window === 'undefined' ? false : window.matchMedia('(max-width: 900px)').matches,
  );
  useEffect(() => {
    const mq = window.matchMedia('(max-width: 900px)');
    const handler = (e: MediaQueryListEvent) => setNarrow(e.matches);
    mq.addEventListener('change', handler);
    return () => mq.removeEventListener('change', handler);
  }, []);
  return narrow;
}

export default function App() {
  const [state, dispatch] = useReducer(reducer, undefined, loadState);
  const narrow = useIsNarrow();

  // 不持久化的临时 UI 状态
  const [activeItemId, setActiveItemId] = useState<string | null>(null);
  const [orientation, setOrientation] = useState<Item['orientation']>('h');
  const [blockModeSide, setBlockModeSide] = useState<Side | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const itemRowRefs = useRef<Map<string, HTMLLIElement>>(new Map());

  const box = state.boxes[state.currentGridId];
  const grid = getGrid(box.gridId);
  const activeItem = activeItemId ? box.items.find((i) => i.id === activeItemId) ?? null : null;

  // 任何状态变化都落盘 -> 刷新后恢复观看方向与草案
  useEffect(() => {
    saveState(state);
  }, [state]);

  // 切换盒型后, 拿起摆放/封格这类临时模式不应带过去
  useEffect(() => {
    setActiveItemId(null);
    setBlockModeSide(null);
  }, [state.currentGridId]);

  const handleCellClick = (side: Side, view: Cell) => {
    const canon = canonicalCell(grid, box.hinge, side, view);
    if (blockModeSide === side) {
      dispatch({ type: 'TOGGLE_BLOCKED', side, cell: canon });
      return;
    }
    if (activeItem) {
      const anchor = anchorFromView(grid, box.hinge, side, view, activeItem.size, orientation);
      dispatch({ type: 'PLACE_ITEM', itemId: activeItem.id, anchor, orientation });
      // 摆放后仍保持选中, 方便继续重摆; 用户可按 Esc 或点其他器材取消
      dispatch({ type: 'SELECT_CELL', cell: canon });
      return;
    }
    dispatch({ type: 'SELECT_CELL', cell: sameCell(state.selected, canon) ? null : canon });
  };

  const handleLocateItem = (itemId: string) => {
    const item = box.items.find((i) => i.id === itemId);
    if (!item || !item.anchor) return;
    dispatch({ type: 'SELECT_CELL', cell: occupiedCells(item)[0] });
    setActiveItemId(null);
    setBlockModeSide(null);
    // 窄窗口下自动切到该器材所在的面
    if (narrow && item.side !== 'AB') {
      dispatch({ type: 'SET_NARROW_SIDE', side: item.side });
    }
    requestAnimationFrame(() => {
      const row = itemRowRefs.current.get(itemId);
      row?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      row?.classList.add('flash');
      window.setTimeout(() => row?.classList.remove('flash'), 1200);
    });
  };

  const handleChecklistJump = (cell: Cell, itemId: string | null, side: Side) => {
    dispatch({ type: 'SELECT_CELL', cell });
    // 窄窗口下切到清单来源面, 保证点回去能看到高亮格
    if (narrow) {
      dispatch({ type: 'SET_NARROW_SIDE', side });
    }
    if (itemId) {
      requestAnimationFrame(() => {
        const row = itemRowRefs.current.get(itemId);
        row?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
        row?.classList.add('flash');
        window.setTimeout(() => row?.classList.remove('flash'), 1200);
      });
    }
  };

  // Esc 取消拿起/封格模式
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setActiveItemId(null);
        setBlockModeSide(null);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const visibleSides: Side[] = narrow ? [state.narrowSide] : ['A', 'B'];
  const pendingCount = useMemo(() => box.items.filter((i) => !i.anchor).length, [box.items]);
  const draftCount = useMemo(() => box.items.filter((i) => i.draft).length, [box.items]);

  return (
    <div className="app">
      <header className="app-header no-print">
        <h1>翻盖教学器材盒 · 两面对照页</h1>
        <p className="hint">
          同一个物理格在盖子侧(A)和底面侧(B)号码不同; 选中格子后翻面, 高亮的仍是同一格。所有改动自动保存在本机浏览器。
        </p>
      </header>

      <section className="panel controls no-print" aria-label="盒型与视图控制">
        <div className="control-group">
          <label htmlFor="grid-select">盒型(格数)</label>
          <select
            id="grid-select"
            value={state.currentGridId}
            onChange={(e) => dispatch({ type: 'SELECT_GRID', gridId: e.target.value })}
          >
            {GRIDS.map((g) => (
              <option key={g.id} value={g.id}>{g.name}</option>
            ))}
          </select>
        </div>
        <div className="control-group">
          <label htmlFor="hinge-select">开盖方向</label>
          <select
            id="hinge-select"
            value={box.hinge}
            onChange={(e) => dispatch({ type: 'SET_HINGE', hinge: e.target.value as Hinge })}
          >
            {(Object.keys(HINGE_LABELS) as Hinge[]).map((h) => (
              <option key={h} value={h}>{HINGE_LABELS[h]}</option>
            ))}
          </select>
        </div>
        <div className="control-group">
          <label>切换观看方向</label>
          <div className="seg">
            {(['A', 'B'] as Side[]).map((s) => (
              <button
                key={s}
                type="button"
                className={`seg-btn ${state.narrowSide === s ? 'active' : ''}`}
                onClick={() => dispatch({ type: 'SET_NARROW_SIDE', side: s })}
                title={narrow ? '窄窗口: 切换看另一面' : '设置窄窗口时默认展示的一面'}
              >
                看 {s} 面{s === 'A' ? '(盖子)' : '(底面)'}
              </button>
            ))}
          </div>
        </div>
        <div className="control-group">
          <label>清单顺序</label>
          <div className="seg">
            <button
              type="button"
              className={`seg-btn ${state.listOrder === 'code' ? 'active' : ''}`}
              onClick={() => dispatch({ type: 'SET_LIST_ORDER', order: 'code' })}
            >
              按编号文字
            </button>
            <button
              type="button"
              className={`seg-btn ${state.listOrder === 'position' ? 'active' : ''}`}
              onClick={() => dispatch({ type: 'SET_LIST_ORDER', order: 'position' })}
            >
              按实物位置
            </button>
          </div>
        </div>
        <div className="control-group">
          <label>带到另一种盒型</label>
          <div className="seg">
            {GRIDS.filter((g) => g.id !== state.currentGridId).map((g) => (
              <button
                key={g.id}
                type="button"
                className="seg-btn"
                onClick={() => dispatch({ type: 'TRANSFER', targetGridId: g.id })}
              >
                迁移到 {g.rows}×{g.cols}
              </button>
            ))}
          </div>
        </div>
        <div className="control-group">
          <label>打印 / 重置</label>
          <div className="seg">
            <button type="button" className="seg-btn primary" onClick={() => window.print()}>
              打印核对清单
            </button>
            <button
              type="button"
              className="seg-btn danger"
              onClick={() => {
                if (window.confirm('恢复内置示例? 当前所有盒型的改动都会清空。')) {
                  dispatch({ type: 'RESET_ALL' });
                  setActiveItemId(null);
                  setBlockModeSide(null);
                }
              }}
            >
              恢复示例
            </button>
          </div>
        </div>
      </section>

      {activeItem && (
        <section className="panel placement-bar no-print" aria-label="摆放工具条">
          <span>
            正在摆放 <strong>{activeItem.code} {activeItem.name}</strong>
            (跨 {activeItem.size} 格
            {activeItem.side === 'AB' ? ' · 两面共用槽' : activeItem.side === 'A' ? ' · 仅 A 面' : ' · 仅 B 面'})
          </span>
          <div className="seg">
            <button
              type="button"
              className={`seg-btn ${orientation === 'h' ? 'active' : ''}`}
              disabled={activeItem.size === 1}
              onClick={() => setOrientation('h')}
            >
              横向
            </button>
            <button
              type="button"
              className={`seg-btn ${orientation === 'v' ? 'active' : ''}`}
              disabled={activeItem.size === 1}
              onClick={() => setOrientation('v')}
            >
              竖向
            </button>
          </div>
          <span className="hint">点格子落位; 冲突会自动留作草案, 按 Esc 取消</span>
          <button type="button" className="btn small ghost" onClick={() => setActiveItemId(null)}>取消</button>
        </section>
      )}

      {box.transfer && (
        <div className="no-print">
          <TransferReportView report={box.transfer} onDismiss={() => dispatch({ type: 'DISMISS_TRANSFER' })} />
        </div>
      )}

      <section className="status-line no-print" aria-live="polite">
        <span className={`badge ${draftCount ? 'badge-draft' : ''}`}>草案 {draftCount} 件</span>
        <span className={`badge ${pendingCount ? 'badge-pending' : ''}`}>待处理 {pendingCount} 件</span>
        <span className="badge">当前盒: {grid.name}</span>
      </section>

      <main className={`layout ${narrow ? 'layout-narrow' : 'layout-wide'}`}>
        <div className="panels">
          {visibleSides.map((side) => (
            <BoxPanel
              key={side}
              box={box}
              side={side}
              selected={state.selected}
              activeItem={activeItem}
              blockMode={blockModeSide === side}
              onToggleBlockMode={() => {
                setActiveItemId(null);
                setBlockModeSide((cur) => (cur === side ? null : side));
              }}
              onCellClick={handleCellClick}
              onJumpBlocked={(cell) => {
                dispatch({ type: 'SELECT_CELL', cell });
                if (narrow) dispatch({ type: 'SET_NARROW_SIDE', side });
              }}
            />
          ))}
        </div>

        <div className="side-column" ref={listRef}>
          <ItemList
            box={box}
            selected={state.selected}
            activeItemId={activeItemId}
            onLocate={handleLocateItem}
            onActivate={(id) => {
              setBlockModeSide(null);
              setActiveItemId((cur) => (cur === id ? null : id));
            }}
            onRemove={(id) => dispatch({ type: 'REMOVE_PLACEMENT', itemId: id })}
            registerRow={(id, el) => {
              if (el) itemRowRefs.current.set(id, el);
              else itemRowRefs.current.delete(id);
            }}
          />
        </div>
      </main>

      <Checklist box={box} order={state.listOrder} onJump={handleChecklistJump} />

      <footer className="app-footer no-print">
        <p className="hint">
          说明: A/B 单面器材即使落在同一物理格也互不冲突(各占各面的槽); 标记「两面共用槽」的器材会同时校验两面。
          草案不占用格子, 调整其他器材后可在清单里「拿起重摆」重新校验。
        </p>
      </footer>
    </div>
  );
}
