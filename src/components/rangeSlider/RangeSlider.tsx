import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  commitInput,
  formatValue,
  getTickCount,
  indexToValue,
  moveThumb,
  moveTrack,
  normalizeInitial,
  nudgeThumb,
  pointerToIndex,
  remapRange,
  ticksToPercent,
  validateScale,
  type DragMode,
  type RangeValues,
  type ThumbKey,
  type TickRange,
} from './logic';
import { NumberInput } from './NumberInput';
import type { RangeSliderProps } from './types';

/** 正在进行的指针拖拽会话 */
interface DragSession {
  mode: DragMode;
  /** 拖拽开始时的刻度快照，Escape / pointercancel 时整体回滚到这里 */
  origin: TickRange;
  /** 轨道平移：起始指针的刻度索引（取整） */
  startIndex?: number;
  pointerId: number;
}

export function RangeSlider(props: RangeSliderProps) {
  const {
    scale,
    value,
    onChange,
    onCommit,
    minGap = 0,
    lowLabel = '下限',
    highLabel = '上限',
    disabled = false,
    dir = 'ltr',
    pageStep = 10,
    onScaleAdjust,
    className,
    tickMarks,
    id,
  } = props;

  // 非法量程在渲染期直接抛错，让父表单尽早暴露配置问题
  validateScale(scale);
  const tickCount = getTickCount(scale);
  const safeGap = Math.max(0, Math.min(minGap, tickCount));
  const reactId = useId();
  const baseId = id ?? `rs-${reactId.replace(/[:]/g, '')}`;

  const [ticks, setTicks] = useState<TickRange>(() =>
    normalizeInitial(value, scale, safeGap),
  );

  const trackRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<DragSession | null>(null);
  // 始终镜像最新 ticks，供挂载在 window 上的事件处理器读取，避免闭包持有旧值
  const ticksRef = useRef(ticks);
  ticksRef.current = ticks;
  const [dragging, setDragging] = useState<DragMode | null>(null);
  // 记住最近一次操作的手柄，重合时据此决定谁叠在上面、谁先接收键盘焦点
  const [activeThumb, setActiveThumb] = useState<ThumbKey | null>(null);

  // ---- 同步外部 props ----------------------------------------------------

  // 量程/步长变化：把旧范围重映射到新刻度，并向父表单说明去向
  const prevScaleRef = useRef(scale);
  useEffect(() => {
    const prev = prevScaleRef.current;
    if (prev === scale) return;
    const oldValues: RangeValues = {
      low: indexToValue(ticks.low, prev),
      high: indexToValue(ticks.high, prev),
    };
    const result = remapRange(oldValues, scale, safeGap);
    prevScaleRef.current = scale;
    if (result.changed) {
      setTicks(result.ticks);
      onScaleAdjust?.(result.adjustment, {
        low: indexToValue(result.ticks.low, scale),
        high: indexToValue(result.ticks.high, scale),
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scale]);

  // 外部 value 变化（父表单重置/赋值）且当前没在拖拽时，吸收进内部状态。
  // 用刻度索引比较，避免 0.1+0.2 式的浮点差异导致死循环。
  const isDraggingRef = useRef(false);
  useLayoutEffect(() => {
    if (isDraggingRef.current) return;
    const external = normalizeInitial(value, scale, safeGap);
    setTicks((current) =>
      current.low === external.low && current.high === external.high
        ? current
        : external,
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value, scale]);

  // ---- 对外通知 ----------------------------------------------------------

  const emit = useCallback(
    (next: TickRange, commit: boolean) => {
      const nextValues: RangeValues = {
        low: indexToValue(next.low, scale),
        high: indexToValue(next.high, scale),
      };
      onChange(nextValues);
      if (commit) onCommit?.(nextValues);
    },
    [scale, onChange, onCommit],
  );

  const applyTicks = useCallback(
    (next: TickRange, commit: boolean) => {
      setTicks(next);
      emit(next, commit);
    },
    [emit],
  );

  // ---- 指针拖拽 ----------------------------------------------------------

  const pointerToTick = useCallback(
    (clientX: number): number => {
      const rect = trackRef.current?.getBoundingClientRect();
      if (!rect) return 0;
      return pointerToIndex(clientX, rect, tickCount, dir === 'rtl');
    },
    [tickCount, dir],
  );

  const beginDrag = useCallback(
    (mode: DragMode, clientX: number, pointerId: number) => {
      if (disabled) return;
      const origin = ticksRef.current;
      const session: DragSession = {
        mode,
        origin,
        pointerId,
        startIndex:
          mode.kind === 'track'
            ? Math.round(pointerToTick(clientX))
            : undefined,
      };
      dragRef.current = session;
      isDraggingRef.current = true;
      setDragging(mode);
      if (mode.kind === 'thumb') setActiveThumb(mode.thumb);
    },
    [disabled, pointerToTick],
  );

  const updateDrag = useCallback(
    (clientX: number) => {
      const session = dragRef.current;
      if (!session) return;
      const current = ticksRef.current;
      const rawIndex = pointerToTick(clientX);

      if (session.mode.kind === 'thumb') {
        const next = moveThumb(
          current,
          session.mode.thumb,
          rawIndex,
          tickCount,
          safeGap,
        );
        setTicks(next);
        emit(next, false);
      } else {
        const delta = Math.round(rawIndex) - (session.startIndex ?? 0);
        const next = moveTrack(current, delta, tickCount);
        setTicks(next);
        emit(next, false);
      }
    },
    [tickCount, safeGap, pointerToTick, emit],
  );

  const cancelDrag = useCallback(() => {
    // Escape / pointercancel：整体回到拖拽开始前的快照
    const session = dragRef.current;
    if (!session) return;
    applyTicks(session.origin, true);
    dragRef.current = null;
    isDraggingRef.current = false;
    setDragging(null);
  }, [applyTicks]);

  const finishDrag = useCallback(() => {
    const session = dragRef.current;
    if (!session) return;
    dragRef.current = null;
    isDraggingRef.current = false;
    setDragging(null);
    emit(ticksRef.current, true);
  }, [emit]);

  // 全局监听：指针移出轨道、松开、取消都能正确收尾
  useEffect(() => {
    if (!dragging) return;
    // 只跟踪发起拖拽的那根指针；某些测试环境的事件没有 pointerId，则不过滤
    const samePointer = (event: PointerEvent): boolean => {
      const activeId = dragRef.current?.pointerId;
      return activeId === undefined || event.pointerId === activeId;
    };
    const onPointerMove = (event: PointerEvent) => {
      if (!samePointer(event)) return;
      updateDrag(event.clientX);
    };
    const onPointerUp = (event: PointerEvent) => {
      if (!samePointer(event)) return;
      finishDrag();
    };
    const onPointerCancel = (event: PointerEvent) => {
      if (!samePointer(event)) return;
      cancelDrag();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        cancelDrag();
      }
    };
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerCancel);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerCancel);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [dragging, updateDrag, finishDrag, cancelDrag]);

  // 卸载时若仍在拖拽（理论上不会），复位标志，避免锁死外部同步
  useEffect(() => {
    return () => {
      isDraggingRef.current = false;
    };
  }, []);

  // ---- 手柄键盘 ----------------------------------------------------------

  const handleThumbKeyDown = (thumb: ThumbKey) => (event: React.KeyboardEvent) => {
    if (disabled) return;
    const next = nudgeThumb(ticks, thumb, event.key, tickCount, safeGap, pageStep);
    if (next === null) {
      if (event.key === 'Home' || event.key === 'End') {
        event.preventDefault();
        const target = event.key === 'Home' ? 0 : tickCount;
        const moved = moveThumb(ticks, thumb, target, tickCount, safeGap);
        setActiveThumb(thumb);
        applyTicks(moved, true);
      }
      return;
    }
    event.preventDefault();
    setActiveThumb(thumb);
    applyTicks(next, true);
  };

  // ---- 数字框确认 --------------------------------------------------------

  const handleNumberCommit = (thumb: ThumbKey, numericValue: number) => {
    const next = commitInput(ticks, thumb, numericValue, scale, safeGap);
    setActiveThumb(thumb);
    applyTicks(next, true);
  };

  // ---- 渲染 --------------------------------------------------------------

  const { lowPct, highPct, widthPct } = ticksToPercent(ticks, tickCount);
  const lowValue = indexToValue(ticks.low, scale);
  const highValue = indexToValue(ticks.high, scale);

  const lowThumbId = `${baseId}-low-thumb`;
  const highThumbId = `${baseId}-high-thumb`;
  const lowInputId = `${baseId}-low-input`;
  const highInputId = `${baseId}-high-input`;

  // 重合时：最近活跃的手柄叠在上层，保证它可点、可聚焦；另一个仍在 DOM 中，
  // 用负 margin 贴在同一位置，键盘 Tab 依旧能分别到达。
  const stacked = ticks.low === ticks.high;
  const lowOnTop = stacked && activeThumb !== 'high';

  const markValues = useMemo(() => tickMarks ?? [], [tickMarks]);

  return (
    <div
      className={`rs-root ${className ?? ''} ${dragging ? 'rs-dragging' : ''}`.trim()}
      dir={dir}
      data-dir={dir}
      data-disabled={disabled || undefined}
    >
      <div className="rs-readouts">
        <NumberInput
          thumb="low"
          label={lowLabel}
          scale={scale}
          committedValue={lowValue}
          disabled={disabled}
          inputId={lowInputId}
          onCommitValue={handleNumberCommit}
        />
        <span className="rs-readout-separator" aria-hidden="true">
          –
        </span>
        <NumberInput
          thumb="high"
          label={highLabel}
          scale={scale}
          committedValue={highValue}
          disabled={disabled}
          inputId={highInputId}
          onCommitValue={handleNumberCommit}
        />
      </div>

      <div
        ref={trackRef}
        className="rs-track"
        onPointerDown={(event) => {
          // 点轨道（不含手柄）：整段平移，保持间隔
          if (disabled || event.button !== 0) return;
          if ((event.target as HTMLElement).closest('.rs-thumb')) return;
          event.preventDefault();
          beginDrag({ kind: 'track' }, event.clientX, event.pointerId);
        }}
      >
        <div
          className="rs-range"
          style={{
            insetInlineStart: `${lowPct}%`,
            width: `${widthPct}%`,
          }}
        />
        {markValues.map((mark) => {
          // RTL 下刻度位置也要随方向镜像
          const directedMark = dir === 'rtl' ? tickCount - mark : mark;
          const pct = (directedMark / tickCount) * 100;
          return (
            <span
              key={mark}
              className="rs-tick"
              style={{ insetInlineStart: `${pct}%` }}
              aria-hidden="true"
            />
          );
        })}

        <button
          type="button"
          id={lowThumbId}
          className={`rs-thumb rs-thumb-low ${lowOnTop ? 'rs-thumb-top' : ''}`.trim()}
          style={{ insetInlineStart: `${lowPct}%` }}
          disabled={disabled}
          aria-label={`${lowLabel}，当前 ${formatValue(lowValue, scale)}`}
          aria-valuetext={formatValue(lowValue, scale)}
          aria-valuenow={lowValue}
          aria-valuemin={scale.min}
          aria-valuemax={scale.max}
          role="slider"
          tabIndex={disabled ? -1 : 0}
          onPointerDown={(event) => {
            if (event.button !== 0) return;
            event.preventDefault();
            event.currentTarget.focus();
            beginDrag({ kind: 'thumb', thumb: 'low' }, event.clientX, event.pointerId);
          }}
          onKeyDown={handleThumbKeyDown('low')}
        />
        <button
          type="button"
          id={highThumbId}
          className={`rs-thumb rs-thumb-high ${!lowOnTop ? 'rs-thumb-top' : ''}`.trim()}
          style={{ insetInlineStart: `${highPct}%` }}
          onPointerDown={(event) => {
            if (event.button !== 0) return;
            event.preventDefault();
            event.currentTarget.focus();
            beginDrag({ kind: 'thumb', thumb: 'high' }, event.clientX, event.pointerId);
          }}
          onKeyDown={handleThumbKeyDown('high')}
          disabled={disabled}
          aria-label={`${highLabel}，当前 ${formatValue(highValue, scale)}`}
          aria-valuetext={formatValue(highValue, scale)}
          aria-valuenow={highValue}
          aria-valuemin={scale.min}
          aria-valuemax={scale.max}
          role="slider"
          tabIndex={disabled ? -1 : 0}
        />
      </div>

      <div className="rs-scale-labels" aria-hidden="true">
        <span>{formatValue(scale.min, scale)}</span>
        <span>{formatValue(scale.max, scale)}</span>
      </div>
    </div>
  );
}
