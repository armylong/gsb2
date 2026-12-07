import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { CardData, MarqueeDragState, MasonryLayout, SelectionMode } from '../types';
import { buildLayout, computeColumnCount, visibleRange } from '../lib/layout';
import { boxFromPoints, previewSelection, rectHits } from '../lib/selection';
import { useElementSize } from '../hooks/useElementSize';
import { CardItem } from './CardItem';

const OVERSCAN = 160;
const EDGE_ZONE = 72;
const MAX_EDGE_SPEED = 26;
const DRAG_THRESHOLD = 4;

export interface GalleryProps {
  cards: CardData[];
  visibleCards: CardData[];
  selectedIds: Set<number>;
  onCommitSelection: (next: Set<number>) => void;
  onToggleOne: (id: number) => void;
  onRangeSelect: (fromId: number, toId: number, additive: boolean) => void;
  onSelectAllVisible: () => void;
  onClear: () => void;
  anchorId: number | null;
  setAnchorId: (id: number | null) => void;
  viewRevision: number;
  onNotify: (message: string) => void;
}

interface DragInternal {
  state: MarqueeDragState;
  /** invert 模式：每张卡第一次被碰到那一刻的选择快照 */
  invertSnapshot: Set<number> | null;
  pointerId: number;
}

export function Gallery(props: GalleryProps) {
  const {
    visibleCards,
    selectedIds,
    onCommitSelection,
    onToggleOne,
    onRangeSelect,
    onSelectAllVisible,
    onClear,
    anchorId,
    setAnchorId,
    viewRevision,
  } = props;

  const { ref: scrollerRef, width, height } = useElementSize<HTMLDivElement>();
  const [scrollTop, setScrollTop] = useState(0);
  const [focusedId, setFocusedId] = useState<number | null>(visibleCards[0]?.id ?? null);
  const [drag, setDrag] = useState<DragInternal | null>(null);

  const columnCount = useMemo(() => (width > 0 ? computeColumnCount(width) : 1), [width]);
  const layout: MasonryLayout = useMemo(
    () => buildLayout(visibleCards, columnCount, width || 800),
    [visibleCards, columnCount, width],
  );

  const orderedIds = useMemo(() => visibleCards.map((c) => c.id), [visibleCards]);
  const cardById = useMemo(() => new Map(visibleCards.map((c) => [c.id, c])), [visibleCards]);

  const renderedRects = useMemo(
    () => (height > 0 ? visibleRange(layout, scrollTop, height, OVERSCAN) : []),
    [layout, scrollTop, height],
  );
  const renderedIdSet = useMemo(() => new Set(renderedRects.map((r) => r.id)), [renderedRects]);

  // ---- 用 ref 保存最新值，供 window 级事件 / RAF 读取，避免监听器反复绑定 ----
  const dragRef = useRef<DragInternal | null>(null);
  dragRef.current = drag;
  const layoutRef = useRef(layout);
  layoutRef.current = layout;
  const propsRef = useRef(props);
  propsRef.current = props;
  const rafRef = useRef<number | null>(null);
  const autoDirRef = useRef<0 | -1 | 1>(0);
  // 指针最新视口坐标：自动滚动期间指针不动，靠它 + 最新 scrollTop 重算内容坐标
  const pointerClientRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });

  // 拖框期间的临时选择（不落盘到父级，松手才 commit；Esc / 失焦直接丢弃）
  const marqueeSelection = useMemo(() => {
    if (!drag) return null;
    return previewSelection(drag.state.baseline, drag.state.touched, drag.state.mode, drag.invertSnapshot);
  }, [drag]);

  const isSelected = useCallback(
    (id: number) => (marqueeSelection ? marqueeSelection.has(id) : selectedIds.has(id)),
    [marqueeSelection, selectedIds],
  );

  const toContentPoint = useCallback((clientX: number, clientY: number) => {
    const el = scrollerRef.current!;
    const rect = el.getBoundingClientRect();
    return { x: clientX - rect.left + el.scrollLeft, y: clientY - rect.top + el.scrollTop };
  }, [scrollerRef]);

  const updateTouched = useCallback((d: DragInternal) => {
    const { originX, originY, curX, curY } = d.state;
    const box = boxFromPoints(originX, originY, curX, curY);
    const hits = rectHits(layoutRef.current, box);
    for (const id of hits) d.state.touched.add(id);
  }, []);

  const finalizeDrag = useCallback(
    (commit: boolean, reason: string) => {
      const d = dragRef.current;
      autoDirRef.current = 0;
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      if (d) {
        if (!d.state.active) {
          // 没越过阈值 = 一次纯点击：默认（替换语义）清空，加选/反选语义下保持原样
          if (d.state.mode === 'replace') {
            propsRef.current.onCommitSelection(new Set());
            propsRef.current.setAnchorId(null);
            propsRef.current.onNotify('空白处点击：已清空选择');
          }
        } else if (commit) {
          updateTouched(d);
          const next = previewSelection(d.state.baseline, d.state.touched, d.state.mode, d.invertSnapshot);
          propsRef.current.onCommitSelection(next);
          const label = d.state.mode === 'replace' ? '替换' : d.state.mode === 'add' ? '加选' : '反选';
          propsRef.current.onNotify(`${reason}：本轮框选（${label}）已按当前布局落定，触碰 ${d.state.touched.size} 张`);
        } else if (!commit) {
          propsRef.current.onNotify('框选已取消，选择恢复到按下前的状态');
        }
      }
      dragRef.current = null;
      setDrag(null);
    },
    [updateTouched],
  );

  // ---- 自动滚动 RAF：指针停在上下边缘时持续带着内容滚 ----
  const ensureRaf = useCallback(() => {
    if (rafRef.current !== null) return;
    const tick = () => {
      const d = dragRef.current;
      const el = scrollerRef.current;
      rafRef.current = null;
      if (!d || !el) return;
      const dir = autoDirRef.current;
      if (dir !== 0) {
        const speed = MAX_EDGE_SPEED;
        const maxTop = el.scrollHeight - el.clientHeight;
        const nextTop = Math.min(maxTop, Math.max(0, el.scrollTop + dir * speed));
        if (nextTop !== el.scrollTop) {
          el.scrollTop = nextTop; // 触发 scroll 事件 -> setScrollTop
        }
        // 指针在视口上没动，内容坐标随滚动变化；起点保持不变（滚出屏幕也认得出）
        const rect = el.getBoundingClientRect();
        d.state.curX = pointerClientRef.current.x - rect.left + el.scrollLeft;
        d.state.curY = pointerClientRef.current.y - rect.top + el.scrollTop;
        updateTouched(d);
        setDrag({ ...d, state: { ...d.state } });
      }
      if (dragRef.current) {
        rafRef.current = requestAnimationFrame(tick);
      }
    };
    rafRef.current = requestAnimationFrame(tick);
  }, [updateTouched, scrollerRef]);

  // ---- 空白处按下：准备框选（移动超过阈值才真正激活） ----
  const handleBackgroundPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const el = scrollerRef.current!;
    el.setPointerCapture(e.pointerId);
    const point = toContentPoint(e.clientX, e.clientY);
    pointerClientRef.current = { x: e.clientX, y: e.clientY };
    const mode: SelectionMode = e.altKey ? 'invert' : e.shiftKey || e.ctrlKey || e.metaKey ? 'add' : 'replace';
    const d: DragInternal = {
      state: {
        originX: point.x,
        originY: point.y,
        curX: point.x,
        curY: point.y,
        touched: new Set(),
        mode,
        baseline: new Set(selectedIds),
        startClientX: e.clientX,
        startClientY: e.clientY,
        active: false,
      },
      invertSnapshot: null,
      pointerId: e.pointerId,
    };
    dragRef.current = d;
    setDrag(d);
    ensureRaf();
  };

  useEffect(() => {
    const onMove = (e: PointerEvent) => {
      const d = dragRef.current;
      const el = scrollerRef.current;
      if (!d || !el || e.pointerId !== d.pointerId) return;
      const rect = el.getBoundingClientRect();
      const offsetY = e.clientY - rect.top;

      if (!d.state.active) {
        const dx = e.clientX - d.state.startClientX;
        const dy = e.clientY - d.state.startClientY;
        if (Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
        d.state.active = true;
        if (d.state.mode === 'invert') {
          // 反选快照在激活瞬间冻结，保证同轮反复经过不反复切换
          d.invertSnapshot = new Set(d.state.baseline);
        }
      }

      const point = { x: e.clientX - rect.left + el.scrollLeft, y: e.clientY - rect.top + el.scrollTop };
      d.state.curX = point.x;
      d.state.curY = point.y;
      pointerClientRef.current = { x: e.clientX, y: e.clientY };

      if (offsetY < EDGE_ZONE) autoDirRef.current = -1;
      else if (offsetY > el.clientHeight - EDGE_ZONE) autoDirRef.current = 1;
      else autoDirRef.current = 0;

      updateTouched(d);
      setDrag({ ...d, state: { ...d.state } });
    };
    const onUp = (e: PointerEvent) => {
      const d = dragRef.current;
      if (!d || e.pointerId !== d.pointerId) return;
      finalizeDrag(true, '松手');
    };
    const onCancel = (e: PointerEvent) => {
      const d = dragRef.current;
      if (!d || e.pointerId !== d.pointerId) return;
      finalizeDrag(false, 'cancel');
    };
    const onBlur = () => finalizeDrag(false, '窗口失焦');
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      window.removeEventListener('blur', onBlur);
    };
  }, [finalizeDrag, scrollerRef, updateTouched]);

  // 卸载时兜底停掉 RAF
  useEffect(() => {
    return () => {
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
    };
  }, []);

  // ---- 过滤 / 排序 / 列数变动：进行中的框选必须有明确收尾（按旧布局先落定） ----
  const prevViewRef = useRef({ viewRevision, columnCount });
  useLayoutEffect(() => {
    const prev = prevViewRef.current;
    if (dragRef.current && (prev.viewRevision !== viewRevision || prev.columnCount !== columnCount)) {
      finalizeDrag(true, prev.viewRevision !== viewRevision ? '筛选/排序变动' : '列数变动');
    }
    prevViewRef.current = { viewRevision, columnCount };
  }, [viewRevision, columnCount, finalizeDrag]);

  const handleScroll = () => {
    const el = scrollerRef.current;
    if (!el) return;
    setScrollTop(el.scrollTop);
  };

  // ---- 卡片点击：单击替换、Ctrl/⌘ 切换、Shift 连选；纯点击不启动框选 ----
  const handleCardClick = (e: React.MouseEvent, id: number) => {
    if (e.shiftKey && anchorId !== null) {
      onRangeSelect(anchorId, id, e.ctrlKey || e.metaKey);
    } else if (e.ctrlKey || e.metaKey) {
      onToggleOne(id);
      setAnchorId(id);
    } else {
      onCommitSelection(new Set([id]));
      setAnchorId(id);
    }
    setFocusedId(id);
  };

  const scrollCardIntoView = useCallback(
    (id: number) => {
      const el = scrollerRef.current;
      const r = layoutRef.current.byId.get(id);
      if (!el || !r) return;
      const viewTop = el.scrollTop;
      const viewBottom = viewTop + el.clientHeight;
      if (r.y < viewTop + 8) el.scrollTop = Math.max(0, r.y - 24);
      else if (r.y + r.h > viewBottom - 8) el.scrollTop = r.y + r.h - el.clientHeight + 24;
    },
    [scrollerRef],
  );

  // 焦点项被过滤掉时，落到当前列表里最接近的一张；重新聚焦列表仍找得到当前项
  useEffect(() => {
    if (visibleCards.length === 0) {
      setFocusedId(null);
      return;
    }
    if (focusedId === null || !cardById.has(focusedId)) {
      setFocusedId(visibleCards[0].id);
    }
  }, [visibleCards, focusedId, cardById]);

  // 焦点变化 / 布局变化后保证焦点卡可见（含虚拟滚动中尚未渲染的卡）
  useLayoutEffect(() => {
    if (focusedId !== null && layout.byId.has(focusedId)) {
      scrollCardIntoView(focusedId);
    }
  }, [focusedId, layout, scrollCardIntoView]);

  const moveFocusHorizontal = (delta: number) => {
    if (orderedIds.length === 0) return;
    const current = focusedId ?? orderedIds[0];
    const idx = orderedIds.indexOf(current);
    const nextIdx = Math.min(orderedIds.length - 1, Math.max(0, idx + delta));
    setFocusedId(orderedIds[nextIdx]);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (orderedIds.length === 0) return;
    // 事件来自卡片内的按钮/输入控件时交给控件自身处理，避免空格等双重触发
    const target = e.target as HTMLElement;
    if (target !== e.currentTarget && !target.classList.contains('card')) return;
    const current = focusedId ?? orderedIds[0];

    // Esc：取消进行中的框选（临时结果丢弃），否则清空选择
    if (e.key === 'Escape') {
      if (dragRef.current) {
        finalizeDrag(false, '键盘 Esc');
      } else {
        onClear();
      }
      e.preventDefault();
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') {
      onSelectAllVisible();
      e.preventDefault();
      return;
    }

    const additive = e.shiftKey;
    const extendTo = (targetId: number) => {
      const base = anchorId ?? current;
      onRangeSelect(base, targetId, e.ctrlKey || e.metaKey);
      setAnchorId(base);
    };

    switch (e.key) {
      case 'ArrowDown': {
        const idx = orderedIds.indexOf(current);
        const r = layout.byId.get(current);
        const next = orderedIds[Math.min(orderedIds.length - 1, idx + (r ? layout.columnCount : 1))];
        if (additive) extendTo(next);
        setFocusedId(next);
        e.preventDefault();
        break;
      }
      case 'ArrowUp': {
        const idx = orderedIds.indexOf(current);
        const r = layout.byId.get(current);
        const next = orderedIds[Math.max(0, idx - (r ? layout.columnCount : 1))];
        if (additive) extendTo(next);
        setFocusedId(next);
        e.preventDefault();
        break;
      }
      case 'ArrowRight':
        if (additive) extendTo(orderedIds[Math.min(orderedIds.length - 1, orderedIds.indexOf(current) + 1)]);
        moveFocusHorizontal(1);
        e.preventDefault();
        break;
      case 'ArrowLeft':
        if (additive) extendTo(orderedIds[Math.max(0, orderedIds.indexOf(current) - 1)]);
        moveFocusHorizontal(-1);
        e.preventDefault();
        break;
      case 'Home': {
        const next = orderedIds[0];
        if (additive) extendTo(next);
        setFocusedId(next);
        e.preventDefault();
        break;
      }
      case 'End': {
        const next = orderedIds[orderedIds.length - 1];
        if (additive) extendTo(next);
        setFocusedId(next);
        e.preventDefault();
        break;
      }
      case 'PageDown': {
        const perPage = Math.max(1, Math.floor(height / 220) * layout.columnCount);
        const next = orderedIds[Math.min(orderedIds.length - 1, orderedIds.indexOf(current) + perPage)];
        setFocusedId(next);
        e.preventDefault();
        break;
      }
      case 'PageUp': {
        const perPage = Math.max(1, Math.floor(height / 220) * layout.columnCount);
        const next = orderedIds[Math.max(0, orderedIds.indexOf(current) - perPage)];
        setFocusedId(next);
        e.preventDefault();
        break;
      }
      case ' ':
      case 'Enter': {
        if (e.shiftKey && anchorId !== null) {
          extendTo(current);
        } else if (e.ctrlKey || e.metaKey) {
          onToggleOne(current);
        } else {
          onCommitSelection(new Set([current]));
          setAnchorId(current);
        }
        e.preventDefault();
        break;
      }
      default:
        break;
    }
  };

  const marqueeBox =
    drag && drag.state.active
      ? boxFromPoints(drag.state.originX, drag.state.originY, drag.state.curX, drag.state.curY)
      : null;

  return (
    <div
      ref={scrollerRef}
      className="gallery-scroller"
      role="listbox"
      aria-multiselectable="true"
      aria-label="图册卡片列表"
      aria-activedescendant={focusedId !== null ? `gallery-card-${focusedId}` : undefined}
      tabIndex={0}
      onScroll={handleScroll}
      onPointerDown={handleBackgroundPointerDown}
      onKeyDown={handleKeyDown}
      style={{ userSelect: 'none' }}
    >
      <div className="gallery-content" style={{ height: layout.totalHeight, width: '100%', position: 'relative' }}>
        {renderedRects.map((rect) => {
          const card = cardById.get(rect.id)!;
          const inMarquee = !!marqueeSelection && marqueeSelection.has(rect.id) && !selectedIds.has(rect.id);
          return (
            <CardItem
              key={rect.id}
              card={card}
              rect={rect}
              selected={isSelected(rect.id)}
              marqueePreview={inMarquee}
              focused={focusedId === rect.id}
              onClickCard={handleCardClick}
              onToggleOne={onToggleOne}
            />
          );
        })}
        {marqueeBox && (
          <div
            className={`marquee marquee--${drag!.state.mode}`}
            style={{
              left: marqueeBox.left,
              top: marqueeBox.top,
              width: marqueeBox.right - marqueeBox.left,
              height: marqueeBox.bottom - marqueeBox.top,
            }}
          />
        )}
      </div>
      <div className="gallery-hud" aria-live="polite">
        <span>
          渲染 {renderedIdSet.size} / {visibleCards.length} 张（共 {props.cards.length} 张数据）
        </span>
        <span>列数 {layout.columnCount}</span>
        <span>
          {drag
            ? `框选中：模式=${drag.state.mode === 'replace' ? '替换' : drag.state.mode === 'add' ? '加选' : '反选'}，触碰 ${drag.state.touched.size} 张${drag.state.active ? '' : '（待激活）'}`
            : '空白处拖拽框选 · Shift/⌃/⌘=加选 · Alt=反选 · Esc=取消'}
        </span>
      </div>
    </div>
  );
}
