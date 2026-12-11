import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

// Canvas trend of ~40k samples, drawn once per payload. One Canvas 2D column
// path per pixel column (min/max preserved, so spikes never disappear), no
// per-point DOM nodes, no animation loop, no timers.
//
// Single series → no legend box; the title names what is plotted. Warning /
// critical / nominal reference lines are labelled status lines (icon + text
// present, never color alone). Hover shows a crosshair + tooltip; the data
// table is the accessible twin. Text uses ink tokens, never the series color.

export interface TrendCanvasProps {
  values: readonly number[];
  from: number;
  stepMs: number;
  decimals: number;
  unit: string;
  warning: number;
  critical: number;
  nominal: number;
  stationName: string;
  metricName: string;
}

type Mode = 'light' | 'dark';

interface Palette {
  surface: string;
  grid: string;
  axis: string;
  ink: string;
  inkSecondary: string;
  inkMuted: string;
  series: string;
  warning: string;
  critical: string;
  nominal: string;
}

const LIGHT: Palette = {
  surface: '#fcfcfb',
  grid: '#e1e0d9',
  axis: '#c3c2b7',
  ink: '#0b0b0b',
  inkSecondary: '#52514e',
  inkMuted: '#898781',
  series: '#2a78d6',
  warning: '#fab219',
  critical: '#d03b3b',
  nominal: '#898781',
};

const DARK: Palette = {
  surface: '#1a1a19',
  grid: '#2c2c2a',
  axis: '#383835',
  ink: '#f0efec',
  inkSecondary: '#c3c2b7',
  inkMuted: '#898781',
  series: '#3987e5',
  warning: '#fab219',
  critical: '#d03b3b',
  nominal: '#898781',
};

function resolveMode(): Mode {
  const attr = document.documentElement.getAttribute('data-theme');
  if (attr === 'dark') return 'dark';
  if (attr === 'light') return 'light';
  return window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

function extent(values: readonly number[]): { min: number; max: number } {
  let min = Infinity;
  let max = -Infinity;
  for (const v of values) {
    if (v < min) min = v;
    if (v > max) max = v;
  }
  return { min, max };
}

function niceTicks(min: number, max: number, count = 4): number[] {
  if (!Number.isFinite(min) || !Number.isFinite(max)) return [];
  if (min === max) return [min];
  const span = max - min;
  const raw = span / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const norm = raw / mag;
  const step = (norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 5 ? 5 : 10) * mag;
  const start = Math.ceil(min / step) * step;
  const ticks: number[] = [];
  for (let v = start; v <= max + step * 1e-9; v += step) ticks.push(v);
  return ticks;
}

const PAD = { top: 22, right: 20, bottom: 30, left: 58 };
const PLOT_HEIGHT = 260;
const CANVAS_HEIGHT = PLOT_HEIGHT + PAD.top + PAD.bottom;

function fmtTime(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function fmtFullTime(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function TrendCanvas(props: TrendCanvasProps) {
  const { values, from, stepMs, decimals, unit, warning, critical, nominal, stationName, metricName } =
    props;
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [mode, setMode] = useState<Mode>(() => resolveMode());
  const [width, setWidth] = useState(640);
  const [hoverX, setHoverX] = useState<number | null>(null);
  const [showTable, setShowTable] = useState(false);

  const palette = mode === 'dark' ? DARK : LIGHT;

  useEffect(() => {
    const onChange = () => setMode(resolveMode());
    const mq = window.matchMedia?.('(prefers-color-scheme: dark)');
    mq?.addEventListener('change', onChange);
    const observer = new MutationObserver(onChange);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    return () => {
      mq?.removeEventListener('change', onChange);
      observer.disconnect();
    };
  }, []);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const measure = () => setWidth(Math.max(280, Math.floor(el.clientWidth)));
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const geometry = useMemo(() => {
    const plotW = Math.max(1, width - PAD.left - PAD.right);
    const { min, max } = extent(values);
    let lo = min;
    let hi = max;
    if (!Number.isFinite(lo) || !Number.isFinite(hi) || lo === hi) {
      lo = (Number.isFinite(lo) ? lo : 0) - 1;
      hi = (Number.isFinite(hi) ? hi : 0) + 1;
    }
    // Keep the warning/nominal references readable when data hugs one of them.
    const padding = (hi - lo) * 0.06;
    lo = Math.min(lo, nominal, warning) - padding;
    hi = Math.max(hi, nominal, warning) + padding;
    const range = hi - lo;
    const yFor = (v: number) => PAD.top + (1 - (v - lo) / range) * PLOT_HEIGHT;
    return { plotW, lo, hi, yFor, min, max };
  }, [values, width, nominal, warning]);

  const draw = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = Math.min(3, window.devicePixelRatio || 1);
    canvas.width = Math.floor(width * dpr);
    canvas.height = Math.floor(CANVAS_HEIGHT * dpr);
    canvas.style.width = `${width}px`;
    canvas.style.height = `${CANVAS_HEIGHT}px`;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = palette.surface;
    ctx.fillRect(0, 0, width, CANVAS_HEIGHT);

    const { plotW, lo, hi, yFor } = geometry;
    const left = PAD.left;
    const right = PAD.left + plotW;
    ctx.font = '11px system-ui, -apple-system, "Segoe UI", sans-serif';

    // Grid + y-axis ticks: solid hairlines, one step off surface.
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'right';
    for (const tick of niceTicks(lo, hi, 4)) {
      const y = Math.round(yFor(tick)) + 0.5;
      ctx.strokeStyle = palette.grid;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(left, y);
      ctx.lineTo(right, y);
      ctx.stroke();
      ctx.fillStyle = palette.inkMuted;
      ctx.fillText(tick.toFixed(decimals), left - 8, y);
    }

    // Status reference lines, each directly labelled (never colour alone).
    const refs: Array<{ v: number; color: string; label: string }> = [
      { v: warning, color: palette.warning, label: '预警' },
      { v: critical, color: palette.critical, label: '临界' },
      { v: nominal, color: palette.nominal, label: '额定' },
    ];
    ctx.textAlign = 'left';
    for (const ref of refs) {
      const y = Math.round(yFor(ref.v)) + 0.5;
      if (y < PAD.top || y > PAD.top + PLOT_HEIGHT) continue;
      ctx.strokeStyle = ref.color;
      ctx.lineWidth = 1;
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(left, y);
      ctx.lineTo(right, y);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = palette.inkSecondary;
      ctx.fillText(ref.label, right - 44, y - 8);
    }

    // Series: one min/max-preserving column per pixel.
    const cols = Math.max(1, Math.floor(plotW));
    const perCol = values.length / cols;
    ctx.beginPath();
    for (let x = 0; x < cols; x++) {
      const start = Math.floor(x * perCol);
      const end = Math.min(values.length, Math.max(start + 1, Math.floor((x + 1) * perCol)));
      let colLo = Infinity;
      let colHi = -Infinity;
      for (let i = start; i < end; i++) {
        const v = values[i]!;
        if (v < colLo) colLo = v;
        if (v > colHi) colHi = v;
      }
      if (!Number.isFinite(colLo)) continue;
      const px = left + x + 0.5;
      const yTop = yFor(colHi);
      const yBottom = yFor(colLo);
      if (x === 0) ctx.moveTo(px, yTop);
      else ctx.lineTo(px, yTop);
      if (yBottom - yTop >= 0.5) ctx.lineTo(px, yBottom);
    }
    ctx.strokeStyle = palette.series;
    ctx.lineWidth = 2;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.stroke();

    // Baseline + x labels (start / mid / end).
    ctx.strokeStyle = palette.axis;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(left, PAD.top + PLOT_HEIGHT + 0.5);
    ctx.lineTo(right, PAD.top + PLOT_HEIGHT + 0.5);
    ctx.stroke();

    ctx.fillStyle = palette.inkMuted;
    ctx.textBaseline = 'top';
    const spanMs = (values.length - 1) * stepMs;
    const xLabels: Array<{ x: number; label: string; align: CanvasTextAlign }> = [
      { x: left, label: fmtTime(from), align: 'left' },
      { x: left + plotW / 2, label: fmtTime(from + spanMs / 2), align: 'center' },
      { x: right, label: fmtTime(from + spanMs), align: 'right' },
    ];
    for (const item of xLabels) {
      ctx.textAlign = item.align;
      ctx.fillText(item.label, item.x, PAD.top + PLOT_HEIGHT + 9);
    }

    // Crosshair + end marker on hover; marker carries a 2px surface ring.
    if (hoverX !== null && values.length > 0) {
      const index = Math.max(
        0,
        Math.min(values.length - 1, Math.round(((hoverX - left) / plotW) * (values.length - 1))),
      );
      const x = left + (index / Math.max(1, values.length - 1)) * plotW;
      ctx.strokeStyle = palette.inkSecondary;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(Math.round(x) + 0.5, PAD.top);
      ctx.lineTo(Math.round(x) + 0.5, PAD.top + PLOT_HEIGHT);
      ctx.stroke();
      const y = yFor(values[index]!);
      ctx.fillStyle = palette.series;
      ctx.beginPath();
      ctx.arc(x, y, 4, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = palette.surface;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(x, y, 5, 0, Math.PI * 2);
      ctx.stroke();
    }
  }, [geometry, hoverX, palette, stepMs, values, width, from]);

  useEffect(() => {
    draw();
  }, [draw]);

  const hover = useMemo(() => {
    if (hoverX === null || values.length === 0) return null;
    const { plotW } = geometry;
    const index = Math.max(
      0,
      Math.min(values.length - 1, Math.round(((hoverX - PAD.left) / plotW) * (values.length - 1))),
    );
    const value = values[index]!;
    const t = from + index * stepMs;
    const status = value >= critical ? '临界' : value >= warning ? '预警' : '正常';
    return { value, t, status, left: PAD.left + (index / Math.max(1, values.length - 1)) * plotW };
  }, [hoverX, geometry, values, from, stepMs, warning, critical]);

  const tableRows = useMemo(() => {
    const stride = Math.max(1, Math.ceil(values.length / 60));
    const rows: Array<{ t: number; v: number }> = [];
    for (let i = 0; i < values.length; i += stride) rows.push({ t: from + i * stepMs, v: values[i]! });
    const last = values.length - 1;
    if (last >= 0 && rows[rows.length - 1]?.t !== from + last * stepMs) {
      rows.push({ t: from + last * stepMs, v: values[last]! });
    }
    return rows;
  }, [values, from, stepMs]);

  const tooltipStyle = useMemo(() => {
    if (!hover) return undefined;
    const tipW = 196;
    const left = hover.left > width - tipW - 24 ? hover.left - tipW - 12 : hover.left + 14;
    return { left, top: PAD.top + 8, width: tipW };
  }, [hover, width]);

  function handleMove(event: React.PointerEvent<HTMLCanvasElement>) {
    const rect = event.currentTarget.getBoundingClientRect();
    const x = event.clientX - rect.left;
    if (x < PAD.left - 6 || x > PAD.left + geometry.plotW + 6) {
      setHoverX(null);
      return;
    }
    setHoverX(x);
  }

  return (
    <div className="trend" ref={wrapRef} data-test="trend-chart">
      <div className="trend-head">
        <div>
          <p className="trend-title">{metricName}趋势</p>
          <p className="trend-sub">
            最近 {values.length.toLocaleString('zh-CN')} 个采样 · 每 {Math.round(stepMs / 60000)} 分钟一点
          </p>
        </div>
        <button
          type="button"
          className="ghost-button"
          aria-pressed={showTable}
          onClick={() => setShowTable((v) => !v)}
        >
          {showTable ? '隐藏数据表' : '数据表'}
        </button>
      </div>
      <ul className="trend-legend" data-test="trend-legend" aria-label="图例">
        <li>
          <span className="legend-line legend-warning" aria-hidden="true" />
          预警线 {warning.toFixed(decimals)}
        </li>
        <li>
          <span className="legend-line legend-critical" aria-hidden="true" />
          临界线 {critical.toFixed(decimals)}
        </li>
        <li>
          <span className="legend-line legend-nominal" aria-hidden="true" />
          额定 {nominal.toFixed(decimals)}
        </li>
      </ul>
      <div className="trend-plot">
        <canvas
          ref={canvasRef}
          data-test="trend-canvas"
          onPointerMove={handleMove}
          onPointerLeave={() => setHoverX(null)}
          onPointerDown={handleMove}
          role="img"
          aria-label={`${stationName} ${metricName}历史趋势，共 ${values.length} 个采样点。${unit}。可切换到数据表查看具体数值。`}
        />
        {hover && tooltipStyle ? (
          <div className="trend-tooltip" style={tooltipStyle} data-test="trend-tooltip">
            <span className="trend-tooltip-value">
              {hover.value.toFixed(decimals)} {unit}
            </span>
            <span className="trend-tooltip-meta">{fmtFullTime(hover.t)}</span>
            <span className="trend-tooltip-meta">状态：{hover.status}</span>
          </div>
        ) : null}
      </div>
      {showTable ? (
        <div className="trend-table-wrap">
          <table className="trend-table" data-test="trend-table">
            <caption className="sr-only">
              {stationName} {metricName} 数据表（抽样展示，含最后一个采样）
            </caption>
            <thead>
              <tr>
                <th scope="col">时间</th>
                <th scope="col">读数（{unit}）</th>
              </tr>
            </thead>
            <tbody>
              {tableRows.map((row) => (
                <tr key={row.t}>
                  <td>{fmtFullTime(row.t)}</td>
                  <td className="num">{row.v.toFixed(decimals)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </div>
  );
}
