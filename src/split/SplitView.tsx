import React, {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import type { Child, Node, PaneNode, Size, SplitNode } from './types';
import { computeSizes, mainOf } from './layout';
import type { MinLookup } from './layout';

export interface PaneDef {
  title: string;
  min: { w: number; h: number };
  render: () => React.ReactNode;
}
export type Registry = Record<string, PaneDef>;

export interface SplitHandlers {
  dragDivider: (splitId: string, index: number, delta: number, px: number[]) => void;
  toggleChild: (splitId: string, index: number) => void;
  togglePane: (paneId: string) => void;
  swapPanes: (a: string, b: string) => void;
  swapSource: string | null;
  setSwapSource: (paneId: string | null) => void;
  tabActive: Record<string, number>;
  setTabActive: (splitId: string, index: number) => void;
}

interface Ctx extends SplitHandlers {
  registry: Registry;
  minOf: MinLookup;
  scrollSave: (paneId: string, top: number) => void;
}

const SplitCtx = createContext<Ctx | null>(null);
const useCtx = (): Ctx => {
  const v = useContext(SplitCtx);
  if (!v) throw new Error('SplitCtx missing');
  return v;
};

const childTitle = (registry: Registry, c: Child): string =>
  c.node.kind === 'pane' ? registry[c.node.paneId]?.title ?? c.node.paneId : '面板组';

/* ---------------- 隔板 ---------------- */

function Divider({
  split,
  index,
  px,
}: {
  split: SplitNode;
  index: number;
  px: number[];
}) {
  const ctx = useCtx();
  const vertical = split.dir === 'row'; // 左右分栏 → 竖直隔板
  const pxRef = useRef(px);
  pxRef.current = px;
  const drag = useRef<{ last: number } | null>(null);

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { last: vertical ? e.clientX : e.clientY };
    e.currentTarget.classList.add('dragging');
  };
  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!drag.current) return;
    const pos = vertical ? e.clientX : e.clientY;
    const delta = pos - drag.current.last;
    drag.current.last = pos;
    if (delta !== 0) ctx.dragDivider(split.id, index, delta, pxRef.current);
  };
  const endDrag = (e: React.PointerEvent<HTMLDivElement>) => {
    drag.current = null;
    e.currentTarget.classList.remove('dragging');
  };
  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const step = e.shiftKey ? 48 : 16;
    const prevKey = vertical ? 'ArrowLeft' : 'ArrowUp';
    const nextKey = vertical ? 'ArrowRight' : 'ArrowDown';
    if (e.key === prevKey || e.key === nextKey) {
      e.preventDefault();
      const delta = (e.key === nextKey ? 1 : -1) * step;
      ctx.dragDivider(split.id, index, delta, pxRef.current);
    } else if (e.key === 'Home') {
      e.preventDefault();
      ctx.toggleChild(split.id, index);
    } else if (e.key === 'End') {
      e.preventDefault();
      ctx.toggleChild(split.id, index + 1);
    }
  };

  const prev = split.children[index];
  const next = split.children[index + 1];
  return (
    <div
      className={`divider ${vertical ? 'divider-v' : 'divider-h'}`}
      role="separator"
      tabIndex={0}
      aria-orientation={vertical ? 'vertical' : 'horizontal'}
      aria-label={`调整 ${childTitle(ctx.registry, prev)} 与 ${childTitle(ctx.registry, next)} 的边界`}
      title="拖动调整；方向键微调（Shift 大步）；Home/End 折叠相邻格"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      onKeyDown={onKeyDown}
    >
      <button
        className="dv-btn"
        tabIndex={-1}
        title={`${prev.collapsed ? '展开' : '折叠'}「${childTitle(ctx.registry, prev)}」`}
        onClick={() => ctx.toggleChild(split.id, index)}
      >
        {vertical ? (prev.collapsed ? '›' : '‹') : prev.collapsed ? '⌄' : '⌃'}
      </button>
      <button
        className="dv-btn"
        tabIndex={-1}
        title={`${next.collapsed ? '展开' : '折叠'}「${childTitle(ctx.registry, next)}」`}
        onClick={() => ctx.toggleChild(split.id, index + 1)}
      >
        {vertical ? (next.collapsed ? '‹' : '›') : next.collapsed ? '⌃' : '⌄'}
      </button>
    </div>
  );
}

/* ---------------- 折叠条 ---------------- */

function CollapsedStrip({
  split,
  index,
  child,
}: {
  split: SplitNode;
  index: number;
  child: Child;
}) {
  const ctx = useCtx();
  const vertical = split.dir === 'row';
  return (
    <div className={`collapsed-strip ${vertical ? 'strip-v' : 'strip-h'}`}>
      <button
        className="strip-expand"
        title={`展开「${childTitle(ctx.registry, child)}」`}
        onClick={() => ctx.toggleChild(split.id, index)}
      >
        {vertical ? '»' : '⌄'}
      </button>
      <span className="strip-title">{childTitle(ctx.registry, child)}</span>
    </div>
  );
}

/* ---------------- 叶子格子 ---------------- */

function PaneView({ node }: { node: PaneNode }) {
  const ctx = useCtx();
  const def = ctx.registry[node.paneId];
  const [dragOver, setDragOver] = useState(false);
  if (!def) {
    return <div className="pane pane-missing">未知格子：{node.paneId}</div>;
  }
  const isSwapSrc = ctx.swapSource === node.paneId;
  const onSwapClick = () => {
    if (ctx.swapSource === null) ctx.setSwapSource(node.paneId);
    else if (ctx.swapSource === node.paneId) ctx.setSwapSource(null);
    else ctx.swapPanes(ctx.swapSource, node.paneId);
  };
  return (
    <section className={`pane ${dragOver ? 'drop-target' : ''}`}>
      <header
        className={`pane-header ${isSwapSrc ? 'swap-src' : ''}`}
        draggable
        onDragStart={(e) => {
          e.dataTransfer.setData('text/pane-id', node.paneId);
          e.dataTransfer.effectAllowed = 'move';
        }}
        onDragOver={(e) => {
          e.preventDefault();
          setDragOver(true);
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragOver(false);
          const src = e.dataTransfer.getData('text/pane-id');
          if (src && src !== node.paneId) ctx.swapPanes(src, node.paneId);
        }}
        title="拖动标题栏到另一格可换位"
      >
        <span className="pane-grip">⠿</span>
        <span className="pane-title">{def.title}</span>
        <button
          className={`ph-btn ${isSwapSrc ? 'active' : ''}`}
          title="换位：点这里，再点目标格的 ⇄"
          onClick={onSwapClick}
        >
          ⇄
        </button>
        <button
          className="ph-btn"
          title={`折叠「${def.title}」`}
          onClick={() => ctx.togglePane(node.paneId)}
        >
          –
        </button>
      </header>
      <div
        className="pane-body"
        data-pane-body={node.paneId}
        onScroll={(e) => ctx.scrollSave(node.paneId, e.currentTarget.scrollTop)}
      >
        {def.render()}
      </div>
    </section>
  );
}

/* ---------------- 窄屏：同组切换 ---------------- */

function TabbedSplit({ node }: { node: SplitNode }) {
  const ctx = useCtx();
  const firstOpen = node.children.findIndex((c) => !c.collapsed);
  const active = Math.min(
    ctx.tabActive[node.id] ?? (firstOpen >= 0 ? firstOpen : 0),
    node.children.length - 1,
  );
  return (
    <div className="tabbed">
      <div className="tab-bar" role="tablist">
        {node.children.map((c, i) => (
          <button
            key={c.node.id}
            role="tab"
            aria-selected={i === active}
            className={`tab ${i === active ? 'active' : ''} ${c.collapsed ? 'was-collapsed' : ''}`}
            onClick={() => {
              if (c.collapsed) ctx.toggleChild(node.id, i); // 折叠过的格子从这里找回
              ctx.setTabActive(node.id, i);
            }}
          >
            {childTitle(ctx.registry, c)}
            {c.collapsed ? '（已折叠）' : ''}
          </button>
        ))}
      </div>
      <div className="tab-body">
        <NodeView node={node.children[active].node} />
      </div>
    </div>
  );
}

/* ---------------- 分组 ---------------- */

function SplitNodeView({ node }: { node: SplitNode }) {
  const ctx = useCtx();
  const ref = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState<Size | null>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(() => {
      const r = el.getBoundingClientRect();
      setBox({ w: r.width, h: r.height });
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const avail = box ? mainOf(box, node.dir) : 0;
  // 窗口（或外层）缩到放不下全部最小尺寸时 → 同组切换；恢复宽屏时权重未动，比例自然还原
  const sizes = box ? computeSizes(node, avail, ctx.minOf) : null;
  const tabMode = box !== null && sizes === null;

  if (tabMode) {
    return (
      <div ref={ref} className="split-outer">
        <TabbedSplit node={node} />
      </div>
    );
  }

  return (
    <div ref={ref} className={`split split-${node.dir}`}>
      {node.children.map((c, i) => {
        const px = sizes ? sizes[i] : 0;
        const style: React.CSSProperties = sizes
          ? { flex: `0 0 ${px}px` }
          : { flex: '1 1 0' };
        return (
          <React.Fragment key={c.node.id}>
            {i > 0 && <Divider split={node} index={i - 1} px={sizes ?? []} />}
            <div className="split-child" style={style}>
              {c.collapsed ? (
                <CollapsedStrip split={node} index={i} child={c} />
              ) : (
                <NodeView node={c.node} />
              )}
            </div>
          </React.Fragment>
        );
      })}
    </div>
  );
}

function NodeView({ node }: { node: Node }) {
  return node.kind === 'pane' ? <PaneView node={node} /> : <SplitNodeView node={node} />;
}

/* ---------------- 根 ---------------- */

export function SplitRoot({
  root,
  registry,
  handlers,
}: {
  root: Node;
  registry: Registry;
  handlers: SplitHandlers;
}) {
  const rootRef = useRef<HTMLDivElement>(null);
  const scrollMap = useRef(new Map<string, number>());

  const minOf: MinLookup = (paneId) => registry[paneId]?.min ?? { w: 120, h: 80 };

  // 每次渲染后把各格的滚动位置写回 —— 换位、折叠重开、标签切换后滚动位置跟格子走
  useLayoutEffect(() => {
    rootRef.current
      ?.querySelectorAll<HTMLElement>('[data-pane-body]')
      .forEach((el) => {
        const id = el.getAttribute('data-pane-body')!;
        const top = scrollMap.current.get(id);
        if (top != null && Math.abs(el.scrollTop - top) > 1) el.scrollTop = top;
      });
  });

  const ctx: Ctx = {
    ...handlers,
    registry,
    minOf,
    scrollSave: (paneId, top) => {
      scrollMap.current.set(paneId, top);
    },
  };

  return (
    <SplitCtx.Provider value={ctx}>
      <div ref={rootRef} className="split-root">
        <NodeView node={root} />
      </div>
    </SplitCtx.Provider>
  );
}
