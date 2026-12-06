import { useMemo } from 'react';
import type { ComponentType, MatrixDims } from '../model/types.ts';
import { keyComponentType, keyId } from '../model/types.ts';
import { rowNode, colNode } from '../model/matrix.ts';

export interface DiagramPath {
  nodes: string[] | null;
  crossedKeys: string[];
}

interface Props {
  dims: MatrixDims;
  components: { global: ComponentType; overrides: Record<string, ComponentType> };
  pressed: Set<string>;
  readSet: Set<string>;
  activeRow: number | null;
  activeCol: number | null;
  selectedKey: string | null;
  path: DiagramPath | null;
  onSelectKey: (id: string) => void;
  onCycleKeyComponent: (id: string) => void;
}

const MARGIN = { top: 56, left: 76, right: 48, bottom: 70 };
const CELL = 104;

/** 行列接线图：横线是被扫描驱动的行，竖线是接上拉读取的列，交点是键（开关/二极管） */
export function MatrixDiagram({
  dims,
  components,
  pressed,
  readSet,
  activeRow,
  activeCol,
  selectedKey,
  path,
  onSelectKey,
  onCycleKeyComponent,
}: Props) {
  const width = MARGIN.left + MARGIN.right + (dims.cols - 1) * CELL;
  const height = MARGIN.top + MARGIN.bottom + (dims.rows - 1) * CELL;
  const xOf = (c: number) => MARGIN.left + c * CELL;
  const yOf = (r: number) => MARGIN.top + r * CELL;

  const pathKeys = useMemo(() => new Set(path?.crossedKeys ?? []), [path]);
  const pathNodes = useMemo(() => new Set(path?.nodes ?? []), [path]);

  const keyState = (r: number, c: number) => {
    const id = keyId(r, c);
    return {
      id,
      pressed: pressed.has(id),
      read: readSet.has(id),
      onPath: pathKeys.has(id),
      selected: selectedKey === id,
      type: keyComponentType(components, id),
      overridden: id in components.overrides,
    };
  };

  return (
    <div className="panel">
      <div className="panel-title">
        行列接线图
        <span className="hint">
          横线=行（扫描驱动），竖线=列（上拉读取）｜点交点选键，点元件符号循环切换该键元件
        </span>
      </div>
      <svg className="matrix-svg" viewBox={`0 0 ${width} ${height}`} role="img" aria-label="键盘矩阵行列接线图">
        <defs>
          <marker id="arrow-path" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
            <path d="M 0 0 L 10 5 L 0 10 z" fill="var(--accent-path)" />
          </marker>
          <marker id="arrow-diode" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
            <path d="M 0 0 L 10 5 L 0 10 z" fill="var(--wire)" />
          </marker>
        </defs>

        {/* 行线 */}
        {Array.from({ length: dims.rows }, (_, r) => {
          const active = activeRow === r;
          return (
            <g key={`row-${r}`}>
              <line
                x1={MARGIN.left - 42}
                y1={yOf(r)}
                x2={width - MARGIN.right + 18}
                y2={yOf(r)}
                className={`wire row-wire ${active ? 'wire-active-row' : ''} ${pathNodes.has(rowNode(r)) ? 'wire-path' : ''}`}
              />
              <text x={MARGIN.left - 48} y={yOf(r) + 4} className="line-label" textAnchor="end">
                R{r}
              </text>
              <text x={width - MARGIN.right + 22} y={yOf(r) + 4} className="line-tag">
                {active ? '◀ 驱动中' : '驱动'}
              </text>
            </g>
          );
        })}

        {/* 列线 */}
        {Array.from({ length: dims.cols }, (_, c) => {
          const active = activeCol === c;
          return (
            <g key={`col-${c}`}>
              <line
                x1={xOf(c)}
                y1={MARGIN.top - 26}
                x2={xOf(c)}
                y2={height - MARGIN.bottom + 16}
                className={`wire col-wire ${active ? 'wire-active-col' : ''} ${pathNodes.has(colNode(c)) ? 'wire-path' : ''}`}
              />
              <text x={xOf(c)} y={MARGIN.top - 32} className="line-label" textAnchor="middle">
                C{c}
              </text>
              <text x={xOf(c)} y={height - MARGIN.bottom + 56} className="line-tag" textAnchor="middle">
                {active ? '读取中 ▲' : '上拉'}
              </text>
            </g>
          );
        })}

        {/* 键交点 */}
        {Array.from({ length: dims.rows }, (_, r) =>
          Array.from({ length: dims.cols }, (_, c) => {
            const s = keyState(r, c);
            const cx = xOf(c);
            const cy = yOf(r);
            return (
              <g
                key={s.id}
                className={`key-node ${s.pressed ? 'closed' : ''} ${s.read ? 'is-read' : ''} ${s.onPath ? 'on-path' : ''} ${s.selected ? 'is-selected' : ''}`}
                transform={`translate(${cx} ${cy})`}
                onClick={() => onSelectKey(s.id)}
                role="button"
                aria-label={`${s.id} ${s.pressed ? '闭合' : '断开'}`}
              >
                {/* 选中光圈 */}
                {s.selected && <circle r={30} className="halo" />}
                {/* 实际闭合（物理按下）：绿色底，与“读到”的红/蓝虚线框区分 */}
                {s.pressed && <rect x={-26} y={-26} width={52} height={52} rx={10} className="closed-box" />}
                {/* 读到的键：底色标记 */}
                {s.read && <rect x={-26} y={-26} width={52} height={52} rx={10} className="read-box" />}
                <KeyGlyph type={s.type} pressed={s.pressed} onCycle={() => onCycleKeyComponent(s.id)} overridden={s.overridden} />
                <text y={40} className="node-id" textAnchor="middle">
                  {s.id}
                </text>
              </g>
            );
          }),
        )}

        {/* 路径电流方向箭头：沿路径节点走线，在跨过的键附近画短箭头 */}
        {path?.nodes && path.nodes.length > 1
          ? path.nodes.slice(1).map((node, i) => {
              const nodes = path.nodes!;
              const a = nodes[i];
              const pa = parseNode(a);
              const pb = parseNode(node);
              // 这一步跨过的键坐标
              const r = pa.kind === 'r' ? pa.idx : pb.idx;
              const c = pa.kind === 'c' ? pa.idx : pb.idx;
              const cx = xOf(c);
              const cy = yOf(r);
              const gap = 18;
              // 行节点 -> 列节点：沿竖线向下；列节点 -> 行节点：沿竖线向上
              const goingDown = pa.kind === 'r';
              const x1 = cx;
              const x2 = cx;
              const y1 = goingDown ? cy + gap : cy - gap;
              const y2 = goingDown ? cy - gap : cy + gap;
              return (
                <line
                  key={`arrow-${i}`}
                  x1={x1}
                  y1={y1}
                  x2={x2}
                  y2={y2}
                  className="path-arrow"
                  markerEnd="url(#arrow-path)"
                />
              );
            })
          : null}
      </svg>
    </div>
  );
}

function parseNode(n: string): { kind: 'r' | 'c'; idx: number } {
  return { kind: n.startsWith('R') ? 'r' : 'c', idx: Number(n.slice(1)) };
}

/** 交点处的元件图形：裸开关 / 带方向的二极管 */
function KeyGlyph({
  type,
  pressed,
  onCycle,
  overridden,
}: {
  type: ComponentType;
  pressed: boolean;
  onCycle: () => void;
  overridden: boolean;
}) {
  // 统一画在竖方向（行在上、列在下），二极管箭头指向允许的电流方向
  if (type === 'none') {
    return (
      <g className="glyph" onClick={(e) => { e.stopPropagation(); onCycle(); }}>
        <circle cy={-12} r={3.2} className="contact" />
        <circle cy={12} r={3.2} className="contact" />
        <line
          x1={0}
          y1={-12}
          x2={pressed ? 0 : 12}
          y2={pressed ? 12 : 2}
          className={`switch-lever ${pressed ? 'lever-closed' : 'lever-open'}`}
          strokeWidth={3}
          strokeLinecap="round"
        />
        {overridden && <circle cx={22} cy={-22} r={4} className="override-dot" />}
      </g>
    );
  }
  // 二极管：三角箭头 + 竖线，r2c 朝下（行→列），c2r 朝上
  const down = type === 'diode-r2c';
  return (
    <g className="glyph" onClick={(e) => { e.stopPropagation(); onCycle(); }}>
      <circle cy={-13} r={3} className="contact" />
      <circle cy={13} r={3} className="contact" />
      <polygon
        points={down ? '-9,-2 9,-2 0,10' : '-9,2 9,2 0,-10'}
        className={`diode-body ${pressed ? 'diode-conducting' : ''}`}
      />
      <line x1={-9} y1={down ? 11 : -11} x2={9} y2={down ? 11 : -11} className="diode-bar" strokeWidth={2.5} />
      <line
        x1={15}
        y1={down ? -8 : 8}
        x2={15}
        y2={down ? 8 : -8}
        className="diode-dir"
        markerEnd="url(#arrow-diode)"
      />
      {overridden && <circle cx={22} cy={-22} r={4} className="override-dot" />}
    </g>
  );
}
