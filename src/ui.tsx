import { createContext, useContext, useEffect, useRef, useState, type CSSProperties, type MouseEvent as ReactMouseEvent, type ReactNode } from 'react';
import { groupHex, type Trace } from './core';

/* ---------------- 全局课堂上下文（定位 / 明细弹窗 / 主题 / 提示） ---------------- */

export interface LessonContextValue {
  theme: 'light' | 'dark';
  focusId: string | null;
  requestFocus: (groupId: string, scrollToRow?: boolean) => void;
  clearFocus: () => void;
  openTrace: (trace: Trace) => void;
  toast: (message: string, kind?: 'ok' | 'err') => void;
}

export const LessonContext = createContext<LessonContextValue | null>(null);

export function useLesson(): LessonContextValue {
  const ctx = useContext(LessonContext);
  if (!ctx) throw new Error('LessonContext missing');
  return ctx;
}

/* ---------------- 容器宽度测量 ---------------- */

export function useWidth<T extends HTMLElement = HTMLDivElement>(initial = 720) {
  const ref = useRef<T | null>(null);
  const [width, setWidth] = useState(initial);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width;
      if (w && w > 0) setWidth(Math.round(w));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return { ref, width };
}

/* ---------------- 图表悬浮提示 ---------------- */

export interface TipRow {
  k: string;
  v: string;
}

export interface TipData {
  x: number;
  y: number;
  title: string;
  rows: TipRow[];
  formula?: string;
}

export function TipBox({ tip, containerWidth }: { tip: TipData | null; containerWidth: number }) {
  if (!tip) return null;
  const flipX = tip.x > containerWidth - 240;
  const flipY = tip.y > 220;
  const style: CSSProperties = {
    left: flipX ? undefined : tip.x + 14,
    right: flipX ? Math.max(8, containerWidth - tip.x + 14) : undefined,
    top: flipY ? undefined : tip.y + 14,
    bottom: flipY ? Math.max(8, 260 - tip.y) : undefined,
  };
  return (
    <div className="tip" role="tooltip" style={style}>
      <div className="tip-title">{tip.title}</div>
      {tip.rows.map((r, i) => (
        <div className="tip-row" key={i}>
          <span className="k">{r.k}</span>
          <span>{r.v}</span>
        </div>
      ))}
      {tip.formula ? <div className="tip-formula">{tip.formula}</div> : null}
    </div>
  );
}

/** 轻量 tooltip 状态钩子 */
export function useTip() {
  const [tip, setTip] = useState<TipData | null>(null);
  return { tip, setTip, clearTip: () => setTip(null) };
}

export function tipPosition(e: ReactMouseEvent<Element>, container: HTMLElement | null) {
  if (!container) return { x: 0, y: 0 };
  const rect = container.getBoundingClientRect();
  return { x: e.clientX - rect.left, y: e.clientY - rect.top };
}

/* ---------------- 图表卡片 ---------------- */

export function ChartCard({
  title,
  sub,
  toolbar,
  legend,
  note,
  twin,
  children,
  className = '',
}: {
  title: string;
  sub?: ReactNode;
  toolbar?: ReactNode;
  legend?: ReactNode;
  note?: ReactNode;
  twin?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={`card chart-card ${className}`}>
      <div className="chart-head">
        <div>
          <div className="chart-title">{title}</div>
          {sub ? <div className="chart-sub">{sub}</div> : null}
        </div>
        {toolbar ? <div className="chart-toolbar">{toolbar}</div> : null}
      </div>
      {legend}
      {children}
      {note ? <div className="chart-note">{note}</div> : null}
      {twin ? <details className="data-twin"><summary>查看本表数据</summary>{twin}</details> : null}
    </section>
  );
}

/* ---------------- 表格孪生（无障碍等价视图） ---------------- */

export function TwinTable({ headers, rows }: { headers: string[]; rows: (string | number)[][] }) {
  return (
    <div className="twin-table-wrap">
      <table className="twin-table">
        <thead>
          <tr>{headers.map((h, i) => <th key={i}>{h}</th>)}</tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i}>{r.map((c, j) => <td key={j}>{c}</td>)}</tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/* ---------------- 弹窗（计算明细） ---------------- */

export function Modal({ title, subtitle, onClose, children }: { title: string; subtitle?: string; onClose: () => void; children: ReactNode }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = prev;
    };
  }, [onClose]);

  return (
    <div className="modal-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="modal" role="dialog" aria-modal="true" aria-label={title}>
        <div className="modal-head">
          <div>
            <h3>{title}</h3>
            {subtitle ? <div className="modal-sub">{subtitle}</div> : null}
          </div>
          <button className="icon-btn modal-close" aria-label="关闭明细" onClick={onClose}>✕</button>
        </div>
        {children}
      </div>
    </div>
  );
}

export function TraceView({ trace }: { trace: Trace }) {
  return (
    <>
      {trace.subtitle ? <p className="card-sub" style={{ marginBottom: 10 }}>{trace.subtitle}</p> : null}
      <div className="trace-steps">
        {trace.steps.map((s, i) => (
          <div className={`trace-step tone-${s.tone ?? 'muted'}`} key={i}>
            <div className="ts-label">{s.label}</div>
            <div className="ts-expr">{s.expr}</div>
            {s.result !== undefined ? <div className="ts-result">{s.result}</div> : null}
          </div>
        ))}
      </div>
      {trace.footer ? <div className="trace-footer">{trace.footer}</div> : null}
    </>
  );
}

/* ---------------- 小组颜色工具（从上下文取主题） ---------------- */

export function useGroupColor() {
  const { theme } = useLesson();
  return (slot: number) => groupHex(slot, theme);
}
