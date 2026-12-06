import { useRef, useState } from 'react';
import type { Bucket, Segment, WindowRange } from '../types';
import { fmtTime, type RoomModel } from '../lib/core';

const W = 960;
const H = 230;
const PL = 58;
const PR = 14;
const PT = 16;
const PB = 32;

const KIND_COLOR: Record<Segment['kind'], string> = {
  normal: '#2563eb',
  zero: '#16a34a',
  gap: '#d97706',
  swap: '#dc2626',
  decrease: '#dc2626',
};

interface Props {
  roomLabel: string;
  model: RoomModel;
  items: Bucket[];
  domain: [number, number];
  win: WindowRange | null;
  onWindow(w: WindowRange | null): void;
  hideEst: boolean;
  splitMode: 'long' | 'split';
  changedSegIds: Set<string>;
}

/** 单个房间的累计读数曲线, 支持拖动选择时间窗口 */
export function Chart(p: Props) {
  const svgRef = useRef<SVGSVGElement>(null);
  const [drag, setDrag] = useState<WindowRange | null>(null);

  const [d0, d1] = p.domain;
  const x = (ms: number) => PL + ((ms - d0) / (d1 - d0)) * (W - PL - PR);

  const effRows = p.model.rows.filter((r) => r.effective);
  const yMax = Math.max(...effRows.map((r) => r.reading.value), 1) * 1.06;
  const y = (v: number) => PT + (1 - v / yMax) * (H - PT - PB);

  const toMs = (clientX: number) => {
    const rect = svgRef.current!.getBoundingClientRect();
    const px = ((clientX - rect.left) / rect.width) * W;
    const t = d0 + ((px - PL) / (W - PL - PR)) * (d1 - d0);
    return Math.min(d1, Math.max(d0, t));
  };

  const active = drag ?? p.win;

  // x 轴刻度
  const ticks: number[] = [];
  const tickCount = 8;
  for (let i = 0; i <= tickCount; i++) ticks.push(d0 + ((d1 - d0) * i) / tickCount);

  // 拆分模式下的补算界点(空心点): 估算块的起点, 排除每段第一块(段首是实测点)
  const estPoints =
    p.splitMode === 'split' && !p.hideEst
      ? p.items.filter((b) => b.estimated && !b.id.endsWith('#0'))
      : [];

  return (
    <div className="chart-wrap">
      <div className="chart-title">{p.roomLabel}</div>
      <svg
        ref={svgRef}
        viewBox={`0 0 ${W} ${H}`}
        className="chart"
        onMouseDown={(e) => {
          const t = toMs(e.clientX);
          setDrag({ a: t, b: t });
        }}
        onMouseMove={(e) => {
          if (drag) setDrag({ a: drag.a, b: toMs(e.clientX) });
        }}
        onMouseUp={() => {
          if (!drag) return;
          const a = Math.min(drag.a, drag.b);
          const b = Math.max(drag.a, drag.b);
          p.onWindow(b - a > 60_000 ? { a, b } : null);
          setDrag(null);
        }}
        onMouseLeave={() => {
          if (drag) {
            const a = Math.min(drag.a, drag.b);
            const b = Math.max(drag.a, drag.b);
            p.onWindow(b - a > 60_000 ? { a, b } : null);
            setDrag(null);
          }
        }}
      >
        {/* 网格与坐标轴 */}
        {ticks.map((t) => (
          <g key={t}>
            <line x1={x(t)} y1={PT} x2={x(t)} y2={H - PB} stroke="#e5e7eb" />
            <text x={x(t)} y={H - PB + 14} fontSize="10" textAnchor="middle" fill="#6b7280">
              {fmtTime(t)}
            </text>
          </g>
        ))}
        {[0, 0.25, 0.5, 0.75, 1].map((f) => (
          <g key={f}>
            <line x1={PL} y1={y(yMax * f)} x2={W - PR} y2={y(yMax * f)} stroke="#f3f4f6" />
            <text x={PL - 6} y={y(yMax * f) + 3} fontSize="10" textAnchor="end" fill="#6b7280">
              {Math.round(yMax * f)}
            </text>
          </g>
        ))}

        {/* 段连线 */}
        {p.model.segments.map((s) => {
          if (s.kind === 'swap') {
            return (
              <g key={s.id}>
                <line
                  x1={x(s.endMs)} y1={PT} x2={x(s.endMs)} y2={H - PB}
                  stroke={KIND_COLOR.swap} strokeDasharray="4 3" strokeWidth={1.5}
                />
                <text x={x(s.endMs) + 4} y={PT + 10} fontSize="10" fill={KIND_COLOR.swap}>
                  换表
                </text>
              </g>
            );
          }
          if (p.hideEst && s.kind === 'gap') return null; // 隐藏估算: 长区间断开
          const changed = p.changedSegIds.has(s.id);
          return (
            <line
              key={s.id}
              x1={x(s.startMs)} y1={y(s.start.value)}
              x2={x(s.endMs)} y2={y(s.end.value)}
              stroke={KIND_COLOR[s.kind]}
              strokeWidth={changed ? 4 : s.kind === 'decrease' ? 2 : 1.8}
              strokeDasharray={s.kind === 'gap' ? '6 4' : s.kind === 'decrease' ? '2 3' : undefined}
              opacity={s.kind === 'decrease' ? 0.7 : 1}
            />
          );
        })}

        {/* 补算界点(空心) */}
        {estPoints.map((b) => (
          <circle
            key={b.id}
            cx={x(b.startMs)} cy={y(b.v0)} r={3}
            fill="#fff" stroke="#d97706" strokeWidth={1.5}
          />
        ))}

        {/* 实测点(实心) */}
        {effRows.map((r) => {
          const ms = new Date(r.reading.time).getTime();
          const bad = r.status.includes('decrease');
          const swap = r.status.includes('swap-start');
          return (
            <circle
              key={r.reading.id}
              cx={x(ms)} cy={y(r.reading.value)} r={3.2}
              fill={bad ? '#dc2626' : swap ? '#7c3aed' : '#1d4ed8'}
            />
          );
        })}

        {/* 选中窗口 */}
        {active && (
          <g>
            <rect
              x={x(Math.min(active.a, active.b))} y={PT}
              width={Math.max(1, x(Math.max(active.a, active.b)) - x(Math.min(active.a, active.b)))}
              height={H - PT - PB}
              fill="rgba(37, 99, 235, 0.12)" stroke="#2563eb" strokeDasharray="3 3"
            />
            <text x={x(Math.min(active.a, active.b)) + 4} y={H - PB - 6} fontSize="10" fill="#1d4ed8">
              {fmtTime(Math.min(active.a, active.b))} ~ {fmtTime(Math.max(active.a, active.b))}
            </text>
          </g>
        )}
      </svg>
      <div className="legend">
        <span><i style={{ background: KIND_COLOR.normal }} />正常</span>
        <span><i style={{ background: KIND_COLOR.zero }} />零用电</span>
        <span><i style={{ background: KIND_COLOR.gap }} />长区间(漏抄)</span>
        <span><i style={{ background: KIND_COLOR.decrease }} />倒退/换表</span>
        <span><em className="dot solid" />实测界点</span>
        <span><em className="dot hollow" />补算界点</span>
        <span className="muted">在图上拖动可选时间窗口, 单击可清除</span>
      </div>
    </div>
  );
}
