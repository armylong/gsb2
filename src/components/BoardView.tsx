import type { Board, Placement, Vec } from '../model';
import { CORNER_LABEL, CORNERS } from '../model';
import { cornerPos, canonicalToDatum, datumToCanonical } from '../geometry';

interface Props {
  board: Board;
  placement: Placement;
  selectedHole: string | null;
  onSelectHole: (id: string) => void;
  /** 测量点换算到板件固有坐标后的位置 */
  measureCanonical: Vec | null;
}

const M = 52;

/**
 * 板件局部图:始终按板件固有方向绘制(不随台面旋转),
 * 基准角高亮,局部读数轴从基准角出发沿板边向板内。
 */
export function BoardView(p: Props) {
  const { board: b, placement: pl } = p;
  const Y = (y: number) => b.height - y;
  const datum = cornerPos(b, pl.datum);

  // 局部坐标轴方向(固有坐标系内):从基准角指向板内
  const du = datumToCanonical({ x: 1, y: 0 }, pl.datum, b);
  const dv = datumToCanonical({ x: 0, y: 1 }, pl.datum, b);
  const uDir = { x: du.x - datum.x, y: du.y - datum.y };
  const vDir = { x: dv.x - datum.x, y: dv.y - datum.y };
  const uEnd = { x: datum.x + uDir.x * 46, y: datum.y + uDir.y * 46 };
  const vEnd = { x: datum.x + vDir.x * 46, y: datum.y + vDir.y * 46 };

  return (
    <svg
      viewBox={`${-M} ${-M} ${b.width + 2 * M} ${b.height + 2 * M}`}
      className="view-svg"
      role="img"
      aria-label="板件局部图"
    >
      {/* 板体 */}
      <rect x={0} y={0} width={b.width} height={b.height} fill="#eef3ee" stroke="#2c5f2d" strokeWidth={2} />

      {/* 四角标注,基准角高亮 */}
      {CORNERS.map((c) => {
        const pos = cornerPos(b, c);
        const isDatum = c === pl.datum;
        const lx = pos.x === 0 ? 6 : -6;
        const anchor = pos.x === 0 ? 'start' : 'end';
        const ly = pos.y === 0 ? 18 : -10;
        return (
          <g key={c}>
            {isDatum && (
              <rect x={pos.x - 7} y={Y(pos.y) - 7} width={14} height={14} fill="none" stroke="#7d3c98" strokeWidth={2.6} />
            )}
            <text x={pos.x + lx} y={Y(pos.y) + ly} fontSize={11} textAnchor={anchor}
              fill={isDatum ? '#7d3c98' : '#6b7d6b'} fontWeight={isDatum ? 800 : 500}>
              {isDatum ? `基准角·${CORNER_LABEL[c]}` : CORNER_LABEL[c]}
            </text>
          </g>
        );
      })}

      {/* 局部读数轴 u/v(从基准角向板内) */}
      <g>
        <line x1={datum.x} y1={Y(datum.y)} x2={uEnd.x} y2={Y(uEnd.y)} stroke="#7d3c98" strokeWidth={2} />
        <line x1={datum.x} y1={Y(datum.y)} x2={vEnd.x} y2={Y(vEnd.y)} stroke="#7d3c98" strokeWidth={2} strokeDasharray="4 3" />
        <text x={uEnd.x + 5} y={Y(uEnd.y) + 4} fontSize={12} fill="#7d3c98" fontWeight={700}>u</text>
        <text x={vEnd.x + 5} y={Y(vEnd.y) + 4} fontSize={12} fill="#7d3c98" fontWeight={700}>v</text>
      </g>

      {/* 孔 */}
      {b.holes.map((h) => {
        const sel = p.selectedHole === h.id;
        const local = canonicalToDatum({ x: h.x, y: h.y }, pl.datum, b);
        return (
          <g key={h.id} onClick={() => p.onSelectHole(h.id)} style={{ cursor: 'pointer' }}>
            <circle cx={h.x} cy={Y(h.y)} r={h.dia / 2 + 3} fill="transparent" />
            <circle cx={h.x} cy={Y(h.y)} r={h.dia / 2} fill="#fff"
              stroke={sel ? '#e91e63' : '#2c5f2d'} strokeWidth={sel ? 3 : 1.8} />
            <text x={h.x + 8} y={Y(h.y) - 7} fontSize={12} fontWeight={sel ? 800 : 600}
              fill={sel ? '#e91e63' : '#1c3d2a'}>
              {h.id}
            </text>
            {sel && (
              <text x={h.x + 8} y={Y(h.y) + 14} fontSize={10.5} fill="#7d3c98">
                ({local.x.toFixed(1)}, {local.y.toFixed(1)})
              </text>
            )}
          </g>
        );
      })}

      {/* 测量点(已换算到板件固有坐标) */}
      {p.measureCanonical && (
        <g>
          <circle cx={p.measureCanonical.x} cy={Y(p.measureCanonical.y)} r={7} fill="none" stroke="#e91e63" strokeWidth={2} />
          <line x1={p.measureCanonical.x - 11} y1={Y(p.measureCanonical.y)} x2={p.measureCanonical.x + 11} y2={Y(p.measureCanonical.y)} stroke="#e91e63" strokeWidth={1.6} />
          <line x1={p.measureCanonical.x} y1={Y(p.measureCanonical.y) - 11} x2={p.measureCanonical.x} y2={Y(p.measureCanonical.y) + 11} stroke="#e91e63" strokeWidth={1.6} />
          <text x={p.measureCanonical.x + 12} y={Y(p.measureCanonical.y) + 14} fontSize={11} fill="#e91e63" fontWeight={700}>测</text>
        </g>
      )}
    </svg>
  );
}
