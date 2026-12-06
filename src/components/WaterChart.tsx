// 水位曲线：可拖动控制点、可表格编辑；叠加显示选中方案每段航程的
// 通航水位窗口，以及在哪里（开船前/途中/靠岸时）碰到限制。
import { useRef, useState } from 'react';
import { ROUTES, STOP_BY_ID, fmt, fmtHM, parseHM, type WaterPoint } from '../data';
import { checkWindow, levelAt, type Itinerary } from '../logic';

const W = 1560;
const H = 260;
const T_MAX = 2880;
const L_MAX = 4;
const x = (t: number) => 30 + (t / T_MAX) * (W - 50);
const y = (l: number) => 20 + (1 - l / L_MAX) * (H - 50);

export function WaterChart({
  water, setWater, plan,
}: {
  water: WaterPoint[];
  setWater: (w: WaterPoint[]) => void;
  plan: Itinerary | null;
}) {
  const svgRef = useRef<SVGSVGElement>(null);
  const [dragId, setDragId] = useState<number | null>(null);
  const sorted = [...water].sort((a, b) => a.t - b.t);
  const path = sorted.map((p, i) => `${i === 0 ? 'M' : 'L'}${x(p.t)},${y(p.level)}`).join(' ');

  function movePoint(id: number, clientX: number, clientY: number) {
    const svg = svgRef.current;
    if (!svg) return;
    const rect = svg.getBoundingClientRect();
    const px = ((clientX - rect.left) / rect.width) * W;
    const py = ((clientY - rect.top) / rect.height) * H;
    const t = Math.round(Math.min(T_MAX, Math.max(0, ((px - 30) / (W - 50)) * T_MAX)) / 5) * 5;
    const l = Math.round(Math.min(L_MAX, Math.max(0, (1 - (py - 20) / (H - 50)) * L_MAX)) * 20) / 20;
    setWater(water.map((p) => (p.id === id ? { ...p, t, level: l } : p)));
  }

  function updatePoint(id: number, patch: Partial<WaterPoint>) {
    setWater(water.map((p) => (p.id === id ? { ...p, ...patch } : p)));
  }

  return (
    <section className="card">
      <h2>水位曲线（虚构，可拖动圆点或改下表）</h2>
      <div className="scroll-x">
        <svg
          ref={svgRef}
          width={W}
          height={H}
          className="diagram"
          onPointerMove={(e) => dragId !== null && movePoint(dragId, e.clientX, e.clientY)}
          onPointerUp={() => setDragId(null)}
          onPointerLeave={() => setDragId(null)}
        >
          {/* 网格 */}
          {Array.from({ length: 25 }, (_, i) => i * 120).map((t) => (
            <g key={t}>
              <line x1={x(t)} y1={20} x2={x(t)} y2={H - 30} stroke={t === 1440 ? '#dc2626' : '#e5e7eb'} strokeWidth={t === 1440 ? 2 : 1} />
              <text x={x(t)} y={H - 16} fontSize={11} textAnchor="middle" fill="#6b7280">{fmt(t)}</text>
            </g>
          ))}
          {[0, 1, 2, 3, 4].map((l) => (
            <g key={l}>
              <line x1={30} y1={y(l)} x2={W - 20} y2={y(l)} stroke="#e5e7eb" />
              <text x={4} y={y(l) + 4} fontSize={11} fill="#6b7280">{l}m</text>
            </g>
          ))}
          {/* 选中方案每段航程的通航窗口 */}
          {plan?.legs.map((leg, i) => {
            const r = ROUTES.find((rr) => rr.id === leg.routeId)!;
            const c = checkWindow(water, r, leg.dep, leg.arr);
            return (
              <g key={i}>
                <rect
                  x={x(leg.dep)} y={y(r.waterMax)}
                  width={x(leg.arr) - x(leg.dep)} height={y(r.waterMin) - y(r.waterMax)}
                  fill={c.ok ? '#16a34a' : '#dc2626'} opacity={0.18}
                />
                <text x={(x(leg.dep) + x(leg.arr)) / 2} y={y(r.waterMax) - 4} fontSize={11} textAnchor="middle" fill={c.ok ? '#15803d' : '#dc2626'}>
                  {r.id} {c.ok ? '可通航' : `${c.phase}超限`}
                </text>
                {!c.ok && <circle cx={x(c.time!)} cy={y(c.level!)} r={6} fill="#dc2626" stroke="#fff" strokeWidth={2} />}
              </g>
            );
          })}
          {/* 水位线 */}
          <path d={path} fill="none" stroke="#0284c7" strokeWidth={2.5} />
          {sorted.map((p) => (
            <circle
              key={p.id} cx={x(p.t)} cy={y(p.level)} r={7}
              fill={dragId === p.id ? '#0369a1' : '#38bdf8'} stroke="#075985" strokeWidth={1.5}
              style={{ cursor: 'grab' }}
              onPointerDown={(e) => { (e.target as Element).releasePointerCapture?.(e.pointerId); setDragId(p.id); }}
            >
              <title>{fmt(p.t)}　{p.level.toFixed(2)} 米</title>
            </circle>
          ))}
        </svg>
      </div>
      <table className="tbl">
        <thead>
          <tr><th>时刻（可超 24:00，如 25:00）</th><th>水位（米）</th><th></th></tr>
        </thead>
        <tbody>
          {sorted.map((p) => (
            <tr key={p.id}>
              <td>
                <input
                  className="tin" defaultValue={fmtHM(p.t)}
                  key={`t${p.id}-${p.t}`}
                  onBlur={(e) => {
                    const v = parseHM(e.target.value);
                    if (v !== null) updatePoint(p.id, { t: v });
                  }}
                />
                <span className="hint">（{fmt(p.t)}）</span>
              </td>
              <td>
                <input
                  className="tin" type="number" step={0.05} min={0} max={4} value={p.level}
                  onChange={(e) => updatePoint(p.id, { level: Number(e.target.value) })}
                />
              </td>
              <td><button className="tab" onClick={() => setWater(water.filter((w) => w.id !== p.id))}>删除</button></td>
            </tr>
          ))}
          <tr>
            <td colSpan={3}>
              <button className="tab" onClick={() => setWater([...water, { id: Math.max(0, ...water.map((w) => w.id)) + 1, t: 720, level: levelAt(water, 720) }])}>
                ＋ 加一个控制点
              </button>
            </td>
          </tr>
        </tbody>
      </table>
      <p className="hint">
        各航段通航水位：{ROUTES.filter((r) => r.id <= 'R8' && Number(r.id.slice(1)) % 2 === 1).map((r) => `${STOP_BY_ID[r.from].name}→${STOP_BY_ID[r.to].name} ${r.waterMin}~${r.waterMax}米`).join('　')}
      </p>
    </section>
  );
}
