import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { FocusNotice, RowRecord } from '../lib/types';
import {
  buildHeaderSegments,
  inRect,
  normalizeRect,
  rectToTsv,
  scrollToColumn,
  type CellAddr,
  type VisibleColumn,
} from '../lib/gridModel';
import { Virtualizer } from '../lib/virtualizer';
import { useElementSize } from '../hooks/useElementSize';
import { SCROLL_KEY } from '../lib/config';

const ROW_ESTIMATE = 56;
const OVERSCAN = 6;
/** 可滚区至少保留的宽度; 放不下就减少生效冻结列 */
const MIN_SCROLL_VIEW = 160;
const HEADER_TOTAL = 64; // 组表头 30 + 列表头 34

export interface GridHandle {
  /** 按可见行索引跳转(纵向), 横向位置保持不变 */
  scrollToRowIndex: (index: number) => void;
}

interface Props {
  rows: RowRecord[];
  columns: VisibleColumn[];
  frozenCount: number;
  totalContentWidth: number;
  onNotice: (n: FocusNotice) => void;
  onColumnResize: (id: string, width: number) => void;
  onCopyToast: (text: string) => void;
  onScrollChange?: (top: number, left: number) => void;
}

interface RowMeasurer {
  (index: number, el: HTMLTableRowElement | null): void;
}

export const CollationGrid = forwardRef<GridHandle, Props>(function CollationGrid(
  {
    rows,
    columns,
    frozenCount,
    totalContentWidth,
    onNotice,
    onColumnResize,
    onCopyToast,
    onScrollChange,
  }: Props,
  ref,
) {
  const scrollerRef = useRef<HTMLDivElement>(null);
  const { ref: viewportRef, size } = useElementSize<HTMLDivElement>();
  const roRef = useRef<ResizeObserver | null>(null);
  const [, force] = useState(0);
  const rerender = useCallback(() => force((n) => n + 1), []);

  const virtualizer = useMemo(() => new Virtualizer(rows.length, ROW_ESTIMATE, OVERSCAN), []);
  virtualizer.ensure(rows.length);

  const [scroll, setScroll] = useState({ top: 0, left: 0 });
  const scrollRef = useRef(scroll);
  scrollRef.current = scroll;
  const rafRef = useRef(0);

  /* ---------- 冻结列溢出降级: 可滚区最小保留 MIN_SCROLL_VIEW ---------- */
  const effectiveFrozen = useMemo(() => {
    let count = Math.min(frozenCount, columns.length);
    let w = 0;
    for (let i = 0; i < count; i++) w += columns[i].width;
    while (count > 1 && size.width > 0 && size.width - w < MIN_SCROLL_VIEW) {
      count -= 1;
      w -= columns[count].width;
    }
    return count;
  }, [columns, frozenCount, size.width]);

  const effectiveFrozenWidth = useMemo(() => {
    let w = 0;
    for (let i = 0; i < effectiveFrozen; i++) w += columns[i].width;
    return w;
  }, [columns, effectiveFrozen]);

  const frozenDegraded = effectiveFrozen < frozenCount;

  /* ---------- 行测量: 一个共享 ResizeObserver 挂所有可见行, 卸载即取消观察 ---------- */
  const registerRow: RowMeasurer = useCallback(
    (index, el) => {
      if (!roRef.current && typeof ResizeObserver !== 'undefined') {
        roRef.current = new ResizeObserver(() => {
          rerender();
        });
      }
      if (el) {
        el.dataset.rowIndex = String(index);
        virtualizer.setHeight(index, el.getBoundingClientRect().height);
        roRef.current?.observe(el);
      }
    },
    [rerender, virtualizer],
  );

  // ref 卸载回调: 取消观察, 避免旧 DOM 残留触发测量
  const unregisterRow = useCallback((el: HTMLTableRowElement | null) => {
    if (el) roRef.current?.unobserve(el);
  }, []);

  useEffect(() => () => roRef.current?.disconnect(), []);

  /* ---------- 鼠标拖选结束 ---------- */
  useEffect(() => {
    const up = () => {
      selectingRef.current = false;
    };
    window.addEventListener('mouseup', up);
    return () => window.removeEventListener('mouseup', up);
  }, []);

  /* ---------- 纵向锚点: 视口高度变化/行数变化后保持眼前词条与横向位置 ----------
   * 注意: 行高测量引起的前缀和重建不在这里做强制校正——那会与用户/程序设置的
   * scrollTop 打架(首帧测量阶段会把位置弹回顶部)。测量后由 React 的 scroll state
   * 重新计算可见区间, 浏览器自身的滚动锚定也会补偿高度变化。
   */
  /* ---------- 纵向锚点 ----------
   * 视口位置/高度变化(外壳工具栏随窗口伸缩会移动表格视口顶), 或行数变化
   * (筛选/排序)时, 把变化前"表头下第一行"钉回表头下相同位置。
   * 行高测量引起的前缀和重建不做强制滚动, 避免与用户/程序设置的 scrollTop 打架。
   */
  const anchorRef = useRef<{ index: number; distanceBelowHeader: number } | null>(null);
  const lastRangeRef = useRef<{ start: number; end: number }>({ start: 0, end: 0 });
  const prevRowCountRef = useRef(rows.length);

  // 每次渲染后记录"表头之下第一个可见行 + 它距表头下沿的像素"
  useLayoutEffect(() => {
    if (!restoredRef.current) return;
    const el = scrollerRef.current;
    if (!el) return;
    const liveTop = el.scrollTop;
    let index = lastRangeRef.current.start;
    const end = lastRangeRef.current.end;
    while (index + 1 < end && virtualizer.offsetOf(index + 1) <= liveTop) {
      index++;
    }
    anchorRef.current = {
      index,
      distanceBelowHeader: virtualizer.offsetOf(index) - liveTop,
    };
  });

  // 视口尺寸变化或行数变化时, 让锚点行回到表头下原来的像素位置
  useLayoutEffect(() => {
    const prevCount = prevRowCountRef.current;
    prevRowCountRef.current = rows.length;
    if (!restoredRef.current) return;
    const countChanged = prevCount !== rows.length;
    if (!countChanged && size.height === 0) return;
    const el = scrollerRef.current;
    const prev = anchorRef.current;
    if (!el || !prev || prev.index >= rows.length) return;
    const target = Math.max(0, virtualizer.offsetOf(prev.index) - prev.distanceBelowHeader);
    if (Math.abs(el.scrollTop - target) > 0.5) {
      el.scrollTop = target;
      setScroll((s) => ({ ...s, top: target }));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [size.height, size.width, rows.length]);

  /* ---------- 可见区间 ---------- */
  const range = virtualizer.range(scroll.top, Math.max(0, size.height - HEADER_TOTAL));
  lastRangeRef.current = range;

  /* ---------- 焦点与矩形选择(用可见行/列索引) ---------- */
  const [focus, setFocus] = useState<CellAddr>({ rowIndex: 0, colIndex: 0 });
  const [anchor, setAnchor] = useState<CellAddr>(focus);
  const focusRef = useRef(focus);
  focusRef.current = focus;
  const selectingRef = useRef(false);

  // 视图行数变化(筛选/排序)后的焦点保留策略
  const prevRowsIdRef = useRef(rows.map((r) => r.id));
  useEffect(() => {
    const prevIds = prevRowsIdRef.current;
    prevRowsIdRef.current = rows.map((r) => r.id);
    if (prevIds.length === 0 || rows.length === 0) {
      setFocus({ rowIndex: 0, colIndex: 0 });
      setAnchor({ rowIndex: 0, colIndex: 0 });
      if (rows.length === 0) {
        onNotice({ kind: 'reset', message: '筛选结果为空, 焦点暂存于首格; 调整筛选后可继续。', timestamp: Date.now() });
      }
      return;
    }
    const oldId = prevIds[Math.min(focusRef.current.rowIndex, prevIds.length - 1)];
    const newIndex = rows.findIndex((r) => r.id === oldId);
    if (newIndex >= 0) {
      if (newIndex !== focusRef.current.rowIndex) {
        setFocus((f) => ({ ...f, rowIndex: newIndex }));
        setAnchor((f) => ({ ...f, rowIndex: newIndex }));
      }
      onNotice({ kind: 'kept', message: `词条「${rows[newIndex].headword}」仍在结果中, 焦点保持在同一条。`, timestamp: Date.now() });
    } else {
      const fallback = Math.min(focusRef.current.rowIndex, rows.length - 1);
      setFocus({ rowIndex: fallback, colIndex: Math.min(focusRef.current.colIndex, columns.length - 1) });
      setAnchor({ rowIndex: fallback, colIndex: Math.min(focusRef.current.colIndex, columns.length - 1) });
      onNotice({
        kind: 'fallback',
        message: `原词条已被筛掉, 焦点落回第 ${fallback + 1} 行「${rows[fallback].headword}」。`,
        timestamp: Date.now(),
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows]);

  // 列数变化(隐藏/重排)后钳制焦点列
  useEffect(() => {
    if (focus.colIndex >= columns.length) {
      setFocus((f) => ({ ...f, colIndex: columns.length - 1 }));
      setAnchor((f) => ({ ...f, colIndex: columns.length - 1 }));
    }
  }, [columns.length]); // eslint-disable-line react-hooks/exhaustive-deps

  /* ---------- 让目标格在视口内(纵向 + 横向自动露出) ---------- */
  const reveal = useCallback(
    (addr: CellAddr, vertical = true) => {
      const el = scrollerRef.current;
      if (!el) return;
      if (vertical) {
        const top = virtualizer.offsetOf(addr.rowIndex);
        const bottom = top + virtualizer.getHeight(addr.rowIndex);
        const viewTop = el.scrollTop;
        const viewBottom = viewTop + el.clientHeight - HEADER_TOTAL;
        if (top < viewTop) el.scrollTop = top;
        else if (bottom > viewBottom) el.scrollTop = bottom - (el.clientHeight - HEADER_TOTAL);
      }
      const nextLeft = scrollToColumn(
        columns,
        addr.colIndex,
        el.scrollLeft,
        el.clientWidth,
        effectiveFrozenWidth,
      );
      if (nextLeft !== el.scrollLeft) el.scrollLeft = nextLeft;
    },
    [columns, effectiveFrozenWidth, virtualizer],
  );

  const moveFocus = useCallback(
    (addr: CellAddr, extend: boolean) => {
      const clamped: CellAddr = {
        rowIndex: Math.max(0, Math.min(addr.rowIndex, rows.length - 1)),
        colIndex: Math.max(0, Math.min(addr.colIndex, columns.length - 1)),
      };
      setFocus(clamped);
      if (!extend) setAnchor(clamped);
      reveal(clamped);
    },
    [columns.length, reveal, rows.length],
  );

  /* ---------- 键盘 ---------- */
  const onKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      const f = focusRef.current;
      const pageRows = Math.max(1, Math.floor((size.height - HEADER_TOTAL) / ROW_ESTIMATE));
      let next: CellAddr | null = null;
      let extend = e.shiftKey;
      switch (e.key) {
        case 'ArrowRight': next = { ...f, colIndex: f.colIndex + 1 }; break;
        case 'ArrowLeft': next = { ...f, colIndex: f.colIndex - 1 }; break;
        case 'ArrowDown': next = { ...f, rowIndex: f.rowIndex + 1 }; break;
        case 'ArrowUp': next = { ...f, rowIndex: f.rowIndex - 1 }; break;
        case 'Tab':
          e.preventDefault();
          next = { ...f, colIndex: f.colIndex + (e.shiftKey ? -1 : 1) };
          extend = false;
          break;
        case 'Home': next = { rowIndex: e.ctrlKey ? 0 : f.rowIndex, colIndex: 0 }; break;
        case 'End': next = { rowIndex: e.ctrlKey ? rows.length - 1 : f.rowIndex, colIndex: columns.length - 1 }; break;
        case 'PageDown': next = { ...f, rowIndex: f.rowIndex + pageRows }; break;
        case 'PageUp': next = { ...f, rowIndex: f.rowIndex - pageRows }; break;
        default: return;
      }
      e.preventDefault();
      moveFocus(next, extend);
    },
    [columns.length, moveFocus, rows.length, size.height],
  );

  /* ---------- 复制(隐藏列不在 columns 中, 天然排除) ---------- */
  const onCopy = useCallback(
    (e: React.ClipboardEvent) => {
      const rect = normalizeRect(anchor, focus);
      const text = rectToTsv(rows, columns, rect);
      e.clipboardData.setData('text/plain', text);
      e.preventDefault();
      const cells = (rect.r1 - rect.r0 + 1) * (rect.c1 - rect.c0 + 1);
      onCopyToast(`已复制 ${cells} 个单元格(TSV), 隐藏列不含在内`);
    },
    [anchor, columns, focus, onCopyToast, rows],
  );

  /* ---------- 滚动事件(rAF 合流) ---------- */
  const onScroll = useCallback(() => {
    const el = scrollerRef.current;
    if (!el) return;
    cancelAnimationFrame(rafRef.current);
    rafRef.current = requestAnimationFrame(() => {
      setScroll({ top: el.scrollTop, left: el.scrollLeft });
      onScrollChange?.(el.scrollTop, el.scrollLeft);
    });
  }, [onScrollChange]);

  /* ---------- 表头分段 ---------- */
  const groupMeta = useMemo(() => {
    const m = new Map<string, { label: string; accent: string }>();
    for (const c of columns) {
      if (!c.def.groupId) continue;
      m.set(c.def.groupId, {
        label: c.def.groupId === 'g-dun' ? '敦煌系统' : c.def.groupId === 'g-ji' ? '辑佚系统' : '注疏系统',
        accent: c.def.groupId === 'g-dun' ? '#5b8def' : c.def.groupId === 'g-ji' ? '#e0833c' : '#3aa675',
      });
    }
    return m;
  }, [columns]);
  const segments = useMemo(
    () => buildHeaderSegments(columns, groupMeta, effectiveFrozen),
    [columns, groupMeta, effectiveFrozen],
  );
  const rect = normalizeRect(anchor, focus);

  /* ---------- 列宽拖拽 ---------- */
  const dragRef = useRef<{ id: string; startX: number; startW: number; min: number } | null>(null);
  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      const d = dragRef.current;
      if (!d) return;
      const w = Math.max(d.min, d.startW + (e.clientX - d.startX));
      onColumnResize(d.id, w);
    };
    const onUp = () => {
      dragRef.current = null;
      document.body.classList.remove('col-resizing');
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, [onColumnResize]);

  const startResize = (e: React.MouseEvent, col: VisibleColumn) => {
    e.preventDefault();
    e.stopPropagation();
    dragRef.current = { id: col.def.id, startX: e.clientX, startW: col.width, min: col.def.minWidth };
    document.body.classList.add('col-resizing');
  };

  /* ---------- 命令式句柄 + 初始滚动恢复(刷新后回到原位置) ---------- */
  useImperativeHandle(
    ref,
    () => ({
      scrollToRowIndex: (index: number) => {
        const el = scrollerRef.current;
        if (!el) return;
        const i = Math.max(0, Math.min(index, rows.length - 1));
        el.scrollTop = virtualizer.offsetOf(i);
      },
    }),
    [rows.length, virtualizer],
  );

  const restoredRef = useRef(false);
  useLayoutEffect(() => {
    if (restoredRef.current) return;
    const el = scrollerRef.current;
    if (!el || size.height === 0) return;
    try {
      const saved = localStorage.getItem(SCROLL_KEY);
      if (saved) {
        const { top, left } = JSON.parse(saved);
        el.scrollLeft = Number(left) || 0;
        el.scrollTop = Number(top) || 0;
      }
    } catch {
      /* ignore */
    }
    restoredRef.current = true;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [size.height]);

  const visibleRows: { row: RowRecord; index: number; top: number }[] = [];
  for (let i = range.start; i < range.end; i++) {
    visibleRows.push({ row: rows[i], index: i, top: virtualizer.offsetOf(i) });
  }

  return (
    <div ref={viewportRef} className="grid-viewport">
      {frozenDegraded && (
        <div className="frozen-warning" role="status">
          窗口过窄: 生效冻结列已从 {frozenCount} 列临时减为 {effectiveFrozen} 列,
          保证右侧可滚区至少 {MIN_SCROLL_VIEW}px; 拉宽窗口后自动恢复。
        </div>
      )}
      <div
        ref={scrollerRef}
        className="grid-scroller"
        onScroll={onScroll}
        tabIndex={0}
        onKeyDown={onKeyDown}
        onCopy={onCopy}
      >
        <table
          className="collation-table"
          style={{ width: Math.max(totalContentWidth, size.width || totalContentWidth) }}
        >
          <colgroup>
            {columns.map((c) => (
              <col key={c.def.id} style={{ width: c.width }} />
            ))}
          </colgroup>
          <thead>
            {/* 上层: 词条角格只占 1 列; 分组段各自渲染, 冻结段 sticky, 跨边界同色两段 */}
            <tr className="group-row">
              <th
                className="group-corner sticky-top sticky-left"
                style={{ top: 0, left: 0, width: columns[0]?.width }}
              >
                词条
              </th>
              {segments.map((s) => {
                let width = 0;
                for (let i = s.from; i <= s.to; i++) width += columns[i].width;
                const isFrozenPart = s.from < effectiveFrozen;
                // sticky left = 该列相对首个冻结列(词条, offset 恒 0)的内容偏移。
                // 正常模式下依次贴在冻结区左缘; 降级时生效冻结列只剩词条, 其 left 为 0。
                const left = columns[s.from].offset;
                return (
                  <th
                    key={`${s.groupId}-${s.split}-${s.from}`}
                    className={`group-th sticky-top ${isFrozenPart ? 'sticky-left' : ''}`}
                    style={{
                      top: 0,
                      left: isFrozenPart ? left : undefined,
                      width,
                      borderTopColor: s.accent,
                      // 完全不透明渐变, 避免 sticky 覆盖相邻段时透出下层文字造成叠压
                      background: `linear-gradient(180deg, ${s.accent} 0%, ${s.accent} 3px, #eef1f6 3px, var(--header-bg) 100%)`,
                    }}
                  >
                    <span className="group-dot" style={{ background: s.accent }} />
                    {s.label}
                    {s.split === 'frozen-part' && <em className="split-tag">续→</em>}
                    {s.split === 'scroll-part' && <em className="split-tag">←续</em>}
                  </th>
                );
              })}
            </tr>
            <tr className="column-row">
              {columns.map((c, ci) => {
                const actuallyFrozen = ci < effectiveFrozen;
                const frozenLeft = c.offset;
                const style: React.CSSProperties = actuallyFrozen
                  ? { top: 30, left: frozenLeft, minWidth: c.width, width: c.width }
                  : { top: 30, minWidth: c.width, width: c.width };
                return (
                  <th
                    key={c.def.id}
                    className={`column-th sticky-top ${actuallyFrozen ? 'sticky-left' : ''} ${
                      ci === effectiveFrozen - 1 ? 'freeze-edge' : ''
                    }`}
                    style={style}
                  >
                    <span className="column-label" title={c.def.label}>
                      {c.def.shortLabel}
                    </span>
                    <span
                      className="col-resizer"
                      onMouseDown={(e) => startResize(e, c)}
                      title="拖动调整列宽"
                    />
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {/* 上下 spacer 行撑开总高度, 可见行保持正常 table 布局(行高天然左右一致) */}
            <tr className="spacer-row" style={{ height: virtualizer.offsetOf(range.start) }}>
              <td colSpan={columns.length} />
            </tr>
            {visibleRows.map(({ row, index }) => (
              <tr
                key={row.id}
                ref={(el) => {
                  if (el) registerRow(index, el);
                  else unregisterRow(el);
                }}
                className="body-row"
                data-row-index={index}
              >
                {columns.map((c, ci) => {
                  const isFocus = focus.rowIndex === index && focus.colIndex === ci;
                  const selected = inRect({ rowIndex: index, colIndex: ci }, rect);
                  const actuallyFrozen = ci < effectiveFrozen;
                  const frozenLeft = c.offset;
                  const style: React.CSSProperties = actuallyFrozen
                    ? { left: frozenLeft, width: c.width, minWidth: c.width }
                    : { width: c.width, minWidth: c.width };
                  return (
                    <td
                      key={c.def.id}
                      className={[
                        'body-cell',
                        actuallyFrozen ? 'is-frozen sticky-left' : '',
                        ci === effectiveFrozen - 1 ? 'freeze-edge' : '',
                        selected ? 'is-selected' : '',
                        isFocus ? 'is-focus' : '',
                      ].join(' ')}
                      style={style}
                      onMouseDown={(e) => {
                        const addr = { rowIndex: index, colIndex: ci };
                        selectingRef.current = true;
                        // 把键盘焦点带到滚动容器, 否则方向键事件落在 body 上
                        scrollerRef.current?.focus({ preventScroll: true });
                        setFocus(addr);
                        if (!e.shiftKey) setAnchor(addr);
                      }}
                      onMouseEnter={() => {
                        if (selectingRef.current) setFocus({ rowIndex: index, colIndex: ci });
                      }}
                    >
                      {c.def.id === 'headword' ? (
                        <span className="headword-text">
                          <span className="seq">{row.seq}</span>
                          {row.headword}
                        </span>
                      ) : (
                        <span className="cell-text">{row.cells[c.def.id] ?? '—'}</span>
                      )}
                    </td>
                  );
                })}
              </tr>
            ))}
            <tr
              className="spacer-row"
              style={{ height: Math.max(0, virtualizer.total - virtualizer.offsetOf(range.end)) }}
            >
              <td colSpan={columns.length} />
            </tr>
          </tbody>
        </table>
      </div>
    </div>
  );
});
