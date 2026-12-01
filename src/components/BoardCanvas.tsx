import { memo } from 'react';
import type { BoardDef, BoardNode, ValveStates } from '../types';

interface Props {
  board: BoardDef;
  states: ValveStates;
  locked: Set<string>;
  wet: Set<string>;
  wetEdge: Set<string>;
  selectedOutlet: string | null;
  highlightNode: string | null;
  pathEdgeIds: Set<string>;
  pathNodeIds: Set<string>;
  /** 每个出口当前可达的水源 id 列表 */
  outletSourceMap: Record<string, string[]>;
  onToggleValve: (id: string) => void;
  onToggleLock: (id: string) => void;
  onSelectOutlet: (id: string | null) => void;
  onFocusNode: (id: string | null) => void;
}

const edgePath = (
  a: BoardNode,
  b: BoardNode,
  waypoints?: { x: number; y: number }[],
): string => {
  const pts = [a, ...(waypoints ?? []), b];
  return pts.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x} ${p.y}`).join(' ');
};

const SourceGlyph = memo(function SourceGlyph({ n }: { n: BoardNode }) {
  return (
    <g>
      <circle r={17} fill={n.sourceColor ?? '#2563eb'} stroke="#0f172a" strokeWidth={1.5} />
      <path d="M -7 4 Q 0 -6 7 4" fill="none" stroke="#fff" strokeWidth={2} />
      <text y={-26} textAnchor="middle" className="node-label">
        {n.label}
      </text>
    </g>
  );
});

const JunctionGlyph = memo(function JunctionGlyph({ n }: { n: BoardNode }) {
  return (
    <g>
      <circle r={5} fill="#475569" />
      <title>{n.label}</title>
    </g>
  );
});

const ValveGlyph = memo(function ValveGlyph({
  n,
  open,
  locked,
  highlighted,
  onToggle,
  onToggleLock,
}: {
  n: BoardNode;
  open: boolean;
  locked: boolean;
  highlighted: boolean;
  onToggle: () => void;
  onToggleLock: () => void;
}) {
  const fill = open ? '#dcfce7' : '#fee2e2';
  const stroke = open ? '#16a34a' : '#dc2626';
  return (
    <g
      className={`valve-group ${highlighted ? 'highlight' : ''} ${locked ? 'locked' : ''}`}
      transform={`translate(${n.x} ${n.y})`}
      onClick={onToggle}
    >
      <rect x={-20} y={-15} width={40} height={30} rx={6} fill={fill} stroke={stroke} strokeWidth={2} />
      {/* 开：两条斜向连通线；关：一道横挡板 */}
      {open ? (
        <path d="M -12 8 L 12 -8" stroke={stroke} strokeWidth={3} fill="none" />
      ) : (
        <path d="M -12 0 L 12 0" stroke={stroke} strokeWidth={3} fill="none" />
      )}
      <text y={-24} textAnchor="middle" className="node-label">
        {n.label}
      </text>
      <text y={26} textAnchor="middle" className={`state-tag ${open ? 'tag-open' : 'tag-closed'}`}>
        {open ? '开' : '关'}
      </text>
      <circle
        r={7}
        cx={20}
        cy={-15}
        className={`lock-dot ${locked ? 'lock-on' : ''}`}
        onClick={(e) => {
          e.stopPropagation();
          onToggleLock();
        }}
      >
        <title>{locked ? '点击解除锁定' : '点击锁定（检修工况）'}</title>
      </circle>
      {locked && (
        <text x={20} y={-11} textAnchor="middle" fontSize={9} fill="#fff" pointerEvents="none">
          🔒
        </text>
      )}
    </g>
  );
});

const CheckGlyph = memo(function CheckGlyph({
  n,
  highlighted,
}: {
  n: BoardNode;
  highlighted: boolean;
}) {
  return (
    <g className={`check-group ${highlighted ? 'highlight' : ''}`} transform={`translate(${n.x} ${n.y})`}>
      <rect x={-18} y={-14} width={36} height={28} rx={5} fill="#e0f2fe" stroke="#0369a1" strokeWidth={2} />
      {/* 单向阀符号：球 + 出口锥，球在来流侧 */}
      <circle cx={-6} cy={0} r={4.5} fill="#0369a1" />
      <path d="M 2 -8 L 12 0 L 2 8 Z" fill="#0369a1" />
      <text y={-24} textAnchor="middle" className="node-label">
        {n.label}
      </text>
    </g>
  );
});

const OutletGlyph = memo(function OutletGlyph({
  n,
  wet,
  sourceColors,
  selected,
  highlighted,
  onSelect,
}: {
  n: BoardNode;
  wet: boolean;
  sourceColors: string[];
  selected: boolean;
  highlighted: boolean;
  onSelect: () => void;
}) {
  return (
    <g
      className={`outlet-group ${selected ? 'selected' : ''} ${highlighted ? 'highlight' : ''}`}
      transform={`translate(${n.x} ${n.y})`}
      onClick={onSelect}
    >
      <path
        d="M -14 -14 L 14 -14 L 14 6 L 0 16 L -14 6 Z"
        fill={wet ? '#f0fdf4' : '#f8fafc'}
        stroke={wet ? '#15803d' : '#94a3b8'}
        strokeWidth={2}
      />
      {wet && sourceColors.length > 0 ? (
        sourceColors.map((c, i) => (
          <circle key={c} cx={-6 + i * 12} cy={-2} r={4} fill={c} stroke="#fff" strokeWidth={1} />
        ))
      ) : (
        <text y={2} textAnchor="middle" fontSize={11} fill="#94a3b8">
          无水
        </text>
      )}
      <text y={32} textAnchor="middle" className="node-label">
        {n.label}
      </text>
    </g>
  );
});

function BoardCanvasInner(props: Props) {
  const {
    board,
    states,
    locked,
    wet,
    wetEdge,
    selectedOutlet,
    highlightNode,
    pathEdgeIds,
    pathNodeIds,
    onToggleValve,
    onToggleLock,
    onSelectOutlet,
    onFocusNode,
  } = props;

  const nodeById = new Map(board.nodes.map((n) => [n.id, n]));
  const sourceColor = (id: string) => nodeById.get(id)?.sourceColor ?? '#2563eb';

  const width = Math.max(...board.nodes.map((n) => n.x)) + 120;
  const height = Math.max(...board.nodes.map((n) => n.y)) + 90;

  return (
    <svg className="board-svg" viewBox={`0 0 ${width} ${height}`} role="img" aria-label={board.name}>
      {/* 管道层 */}
      <g>
        {board.edges.map((e) => {
          const a = nodeById.get(e.a)!;
          const b = nodeById.get(e.b)!;
          const isWet = wetEdge.has(e.id);
          const onPath = pathEdgeIds.has(e.id);
          return (
            <path
              key={e.id}
              d={edgePath(a, b, e.waypoints)}
              className={`pipe ${isWet ? 'pipe-wet' : 'pipe-dry'} ${onPath ? 'pipe-path' : ''}`}
            />
          );
        })}
      </g>

      {/* 节点层 */}
      <g>
        {board.nodes.map((n) => {
          const highlighted = highlightNode === n.id || pathNodeIds.has(n.id);
          switch (n.kind) {
            case 'source':
              return (
                <g key={n.id} transform={`translate(${n.x} ${n.y})`}>
                  <SourceGlyph n={n} />
                </g>
              );
            case 'junction':
              return (
                <g key={n.id} transform={`translate(${n.x} ${n.y})`}>
                  <JunctionGlyph n={n} />
                </g>
              );
            case 'valve':
              return (
                <ValveGlyph
                  key={n.id}
                  n={n}
                  open={states[n.id] !== 'closed'}
                  locked={locked.has(n.id)}
                  highlighted={highlighted}
                  onToggle={() => onToggleValve(n.id)}
                  onToggleLock={() => onToggleLock(n.id)}
                />
              );
            case 'check':
              return (
                <g key={n.id} onMouseEnter={() => onFocusNode(n.id)} onMouseLeave={() => onFocusNode(null)}>
                  <CheckGlyph n={n} highlighted={highlighted} />
                </g>
              );
            case 'outlet':
              return (
                <OutletGlyph
                  key={n.id}
                  n={n}
                  wet={wet.has(n.id)}
                  sourceColors={(props.outletSourceMap[n.id] ?? []).map(sourceColor)}
                  selected={selectedOutlet === n.id}
                  highlighted={highlighted}
                  onSelect={() => onSelectOutlet(n.id)}
                />
              );
            default:
              return null;
          }
        })}
      </g>
    </svg>
  );
}

export const BoardCanvas = memo(BoardCanvasInner);
