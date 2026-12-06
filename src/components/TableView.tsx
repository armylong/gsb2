import type { Board, Fixture, Placement, Table, Vec } from '../model';
import { CORNER_LABEL } from '../model';
import { cornerPos, canonicalToTable, type PlacementEval } from '../geometry';

interface Props {
  table: Table;
  fixture: Fixture;
  board: Board;
  placement: Placement;
  evalRes: PlacementEval;
  selectedHole: string | null;
  onSelectHole: (id: string) => void;
  measurePoint: Vec | null;
}

const M = 46; // 边距 px(1px = 1mm)

/** 台面俯视图:台面坐标 y 向上,SVG y 向下,故统一翻转 */
export function TableView(p: Props) {
  const { table: T, fixture: fx, evalRes: ev } = p;
  const Y = (y: number) => T.height - y;
  const datumTable = canonicalToTable(cornerPos(p.board, p.placement.datum), p.placement, p.board, T);

  return (
    <svg
      viewBox={`${-M} ${-M} ${T.width + 2 * M} ${T.height + 2 * M}`}
      className="view-svg"
      role="img"
      aria-label="台面俯视图"
    >
      <defs>
        <pattern id="hatchStop" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
          <rect width="6" height="6" fill="#fde2e2" />
          <line x1="0" y1="0" x2="0" y2="6" stroke="#d64545" strokeWidth="1.4" />
        </pattern>
        <pattern id="hatchClamp" width="7" height="7" patternUnits="userSpaceOnUse" patternTransform="rotate(-45)">
          <rect width="7" height="7" fill="#fff3d6" />
          <line x1="0" y1="0" x2="0" y2="7" stroke="#d99a17" strokeWidth="1.6" />
        </pattern>
      </defs>

      {/* 台面 */}
      <rect x={0} y={0} width={T.width} height={T.height} fill="#f4f7fa" stroke="#33475b" strokeWidth={2} />

      {/* 台面原点与方向(固定) */}
      <g>
        <line x1={0} y1={Y(0)} x2={56} y2={Y(0)} stroke="#c0392b" strokeWidth={2} markerEnd="url(#arrR)" />
        <line x1={0} y1={Y(0)} x2={0} y2={Y(56)} stroke="#1e8449" strokeWidth={2} />
        <polygon points="56,0 48,-4 48,4" transform={`translate(0 ${Y(0)})`} fill="#c0392b" />
        <polygon points="0,0 -4,8 4,8" transform={`translate(0 ${Y(56)}) rotate(180 0 0)`} fill="#1e8449" />
        <circle cx={0} cy={Y(0)} r={3.4} fill="#33475b" />
        <text x={60} y={Y(0) + 4} fontSize={13} fill="#c0392b" fontWeight={700}>X</text>
        <text x={-5} y={Y(64)} fontSize={13} fill="#1e8449" fontWeight={700}>Y</text>
        <text x={6} y={Y(0) + 16} fontSize={11} fill="#33475b">O 台面原点(左下角)</text>
      </g>

      {/* 挡块:不可放板 */}
      {fx.stops.map((s) => (
        <g key={s.id}>
          <rect x={s.x} y={Y(s.y + s.h)} width={s.w} height={s.h} fill="url(#hatchStop)" stroke="#d64545" strokeWidth={1.6} />
          <text x={s.x + 5} y={Y(s.y + s.h) + 15} fontSize={11} fill="#a33333">{s.name}·禁放</text>
        </g>
      ))}

      {/* 压条:板可放下,其下孔不可操作 */}
      {fx.clamps.map((c) => (
        <g key={c.id}>
          <rect x={c.x} y={Y(c.y + c.h)} width={c.w} height={c.h} fill="url(#hatchClamp)" stroke="#d99a17" strokeWidth={1.4} />
          <text x={c.x + 4} y={Y(c.y + c.h) + 13} fontSize={10.5} fill="#9a6d0a">{c.name}</text>
        </g>
      ))}

      {/* 板的外接矩形 */}
      <rect
        x={ev.boardRect.x}
        y={Y(ev.boardRect.y + ev.boardRect.h)}
        width={ev.boardRect.w}
        height={ev.boardRect.h}
        fill="rgba(52,120,200,0.10)"
        stroke={ev.fits ? '#2f6fc0' : '#c0392b'}
        strokeWidth={2}
        strokeDasharray="7 4"
      />

      {/* 基准角在台面上的位置 */}
      <g>
        <rect x={datumTable.x - 6} y={Y(datumTable.y) - 6} width={12} height={12} fill="none" stroke="#7d3c98" strokeWidth={2.4} />
        <text x={datumTable.x + 9} y={Y(datumTable.y) - 8} fontSize={11} fill="#7d3c98" fontWeight={700}>
          基准角(板{CORNER_LABEL[p.placement.datum]})
        </text>
      </g>

      {/* 孔 */}
      {ev.holes.map((h) => {
        const sel = p.selectedHole === h.hole.id;
        const blocked = h.underClamps.length > 0;
        const fill = !ev.fits ? '#b9c4cf' : blocked ? '#e67e22' : '#ffffff';
        return (
          <g key={h.hole.id} onClick={() => p.onSelectHole(h.hole.id)} style={{ cursor: 'pointer' }}>
            <circle cx={h.table.x} cy={Y(h.table.y)} r={h.hole.dia / 2 + 3} fill="transparent" />
            <circle
              cx={h.table.x}
              cy={Y(h.table.y)}
              r={h.hole.dia / 2}
              fill={fill}
              stroke={sel ? '#e91e63' : blocked ? '#b95c00' : '#2f6fc0'}
              strokeWidth={sel ? 3 : 1.8}
            />
            {blocked && ev.fits && (
              <text x={h.table.x} y={Y(h.table.y) + 3.6} fontSize={10} textAnchor="middle" fill="#fff" fontWeight={700}>✕</text>
            )}
            <text x={h.table.x + 8} y={Y(h.table.y) - 7} fontSize={12} fontWeight={sel ? 800 : 600}
              fill={sel ? '#e91e63' : '#1c3d5a'}>
              {h.hole.id}
            </text>
          </g>
        );
      })}

      {/* 测量点 */}
      {p.measurePoint && (
        <g>
          <circle cx={p.measurePoint.x} cy={Y(p.measurePoint.y)} r={7} fill="none" stroke="#e91e63" strokeWidth={2} />
          <line x1={p.measurePoint.x - 11} y1={Y(p.measurePoint.y)} x2={p.measurePoint.x + 11} y2={Y(p.measurePoint.y)} stroke="#e91e63" strokeWidth={1.6} />
          <line x1={p.measurePoint.x} y1={Y(p.measurePoint.y) - 11} x2={p.measurePoint.x} y2={Y(p.measurePoint.y) + 11} stroke="#e91e63" strokeWidth={1.6} />
          <text x={p.measurePoint.x + 12} y={Y(p.measurePoint.y) + 14} fontSize={11} fill="#e91e63" fontWeight={700}>测</text>
        </g>
      )}
    </svg>
  );
}
