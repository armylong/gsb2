import {
  type Column,
  type Crossing,
  type EditImpact,
  type Foot,
  type HoleId,
  type Lacing,
  type PendingEdit,
  type Segment,
  buildSegments,
  findCrossings,
  holeKey,
  sameHole,
  screenCol,
  segmentWarnings,
  visibleLacing,
} from '../model/lacing';
export const END_COLORS: Record<Column, string> = {
  A: '#1d5fc4',
  B: '#b4450b',
};

const PAD_L = 64;
const PAD_R = 64;
const PAD_T = 52;
const PAD_B = 44;
const COL_GAP = 150;
const ROW_GAP = 74;

interface PlanProps {
  lacing: Lacing;
  foot: Foot;
  lifted: Column | null;
  selectedStep: number | null;
  pending: PendingEdit | null;
  impact: EditImpact | null;
  acknowledged: string[];
  cursor: number;
  onSelectStep: (index: number) => void;
  onToggleLift: (endId: Column) => void;
  onCrossingClick: (crossing: Crossing, removed: boolean) => void;
  onHoleClick?: (hole: HoleId) => void;
}

interface Pt {
  x: number;
  y: number;
}

function holeXY(h: HoleId, foot: Foot): Pt {
  return {
    x: PAD_L + screenCol(h.col, foot) * COL_GAP,
    y: PAD_T + h.row * ROW_GAP,
  };
}

function abstractToScreen(x: number, y: number, foot: Foot): Pt {
  const sx = foot === 'R' ? x : 1 - x;
  return { x: PAD_L + sx * COL_GAP, y: PAD_T + y * ROW_GAP };
}

function segEndpoints(s: Segment, foot: Foot): [Pt, Pt] {
  return [holeXY(s.from, foot), holeXY(s.to, foot)];
}

function mid(p: Pt, q: Pt): Pt {
  return { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 };
}

export function planWidth() {
  return PAD_L + COL_GAP + PAD_R;
}
export function planHeight(rows: number) {
  return PAD_T + (rows - 1) * ROW_GAP + PAD_B;
}

export function ShoePlan(props: PlanProps) {
  const { lacing, foot, lifted, selectedStep, pending, impact, acknowledged, cursor } = props;
  const preview = pending !== null && impact !== null;
  const drawn: Lacing = preview ? impact.next : visibleLacing(lacing, cursor);
  const segments = buildSegments(drawn);
  const crossings = findCrossings(drawn);
  const warnings = segmentWarnings(drawn);
  const rows = drawn.rows;
  const w = planWidth();
  const h = planHeight(rows);

  const removedKeys = new Set(impact?.removed.map((c) => c.key) ?? []);
  const addedKeys = new Set(impact?.added.map((c) => c.key) ?? []);
  const editedPassIds = new Set<string>();
  if (pending) {
    if (pending.kind === 'remove' || pending.kind === 'flip') {
      editedPassIds.add(lacing.passes[pending.index]?.id ?? '');
    }
  }
  const insertedId =
    pending?.kind === 'insert' ? impact?.next.passes[pending.index]?.id : undefined;
  if (insertedId) editedPassIds.add(insertedId);

  // 每个孔上最后一次动作(用于画进出方向箭头)
  const holeAction = new Map<string, { dir: Segment['dir']; endId: Column }>();
  for (const a of drawn.anchors) {
    holeAction.set(holeKey(a.hole), { dir: a.dir, endId: a.endId });
  }
  for (const s of segments) {
    if (s.kind === 'pass') holeAction.set(holeKey(s.to), { dir: s.dir, endId: s.endId });
  }

  // 提起线端经过的孔
  const liftedHoles = new Set<string>();
  if (lifted) {
    for (const s of segments.filter((x) => x.endId === lifted)) {
      liftedHoles.add(holeKey(s.from));
      liftedHoles.add(holeKey(s.to));
    }
  }

  const passSegments = segments.filter((s) => s.kind === 'pass');
  const topSegs = passSegments.filter((s) => s.side === 'top');
  const underSegs = passSegments.filter((s) => s.side === 'under');

  const dim = (s: Segment) => (lifted && s.endId !== lifted ? 0.22 : 1);
  const widthOf = (s: Segment) => (lifted === s.endId ? 8 : selectedStep !== null && drawn.passes[selectedStep]?.id === s.refId ? 7.5 : 5);

  const crossingPt = (c: Crossing): Pt => abstractToScreen(c.x, c.y, foot);

  return (
    <svg
      className="shoe-plan"
      viewBox={`0 0 ${w} ${h}`}
      role="img"
      aria-label={`${foot === 'R' ? '右脚' : '左脚'}平面穿线图`}
    >
      <rect x={8} y={8} width={w - 16} height={h - 16} rx={18} className="upper-bg" />
      <line
        x1={PAD_L + COL_GAP / 2}
        y1={PAD_T - 18}
        x2={PAD_L + COL_GAP / 2}
        y2={PAD_T + (rows - 1) * ROW_GAP + 18}
        className="center-line"
      />
      <text x={PAD_L + COL_GAP / 2} y={26} className="zone-label" textAnchor="middle">
        鞋头
      </text>
      <text
        x={PAD_L + COL_GAP / 2}
        y={PAD_T + (rows - 1) * ROW_GAP + 32}
        className="zone-label"
        textAnchor="middle"
      >
        鞋口
      </text>

      {/* 列标题: 抽象列名 + 本视角左右 */}
      {(['A', 'B'] as Column[]).map((col) => {
        const p = holeXY({ col, row: 0 }, foot);
        return (
          <text key={col} x={p.x} y={PAD_T - 30} className="col-label" textAnchor="middle">
            {col} 列 · {screenCol(col, foot) === 0 ? '左孔' : '右孔'}
          </text>
        );
      })}

      {/* 排号 */}
      {Array.from({ length: rows }, (_, r) => (
        <text
          key={`r${r}`}
          x={PAD_L + COL_GAP / 2}
          y={PAD_T + r * ROW_GAP + 4}
          className="row-label"
          textAnchor="middle"
        >
          {r + 1}
        </text>
      ))}

      {/* 鞋舌下走线(虚线) */}
      {underSegs.map((s) => {
        const [p, q] = segEndpoints(s, foot);
        const edited = editedPassIds.has(s.refId);
        return (
          <g key={s.id} opacity={dim(s)}>
            <line
              x1={p.x}
              y1={p.y}
              x2={q.x}
              y2={q.y}
              stroke={END_COLORS[s.endId]}
              strokeWidth={widthOf(s)}
              strokeDasharray="7 7"
              strokeLinecap="round"
              className={edited ? 'seg-edited' : 'lace-line'}
              onClick={() => props.onSelectStep(drawn.passes.findIndex((x) => x.id === s.refId))}
            >
              <title>{`${s.endId} 端 · 鞋舌下走线`}</title>
            </line>
          </g>
        );
      })}

      {/* 鞋面上方走线: 先全画, 再在交叉处给压线下方的线挖缺口, 最后重画压线方 */}
      {topSegs.map((s) => {
        const [p, q] = segEndpoints(s, foot);
        return (
          <line
            key={`base-${s.id}`}
            x1={p.x}
            y1={p.y}
            x2={q.x}
            y2={q.y}
            stroke={END_COLORS[s.endId]}
            strokeWidth={widthOf(s)}
            strokeLinecap="round"
            opacity={dim(s)}
            className={editedPassIds.has(s.refId) ? 'seg-edited' : 'lace-line'}
            onClick={() => props.onSelectStep(drawn.passes.findIndex((x) => x.id === s.refId))}
          />
        );
      })}
      {crossings.map((c) => {
        const under = c.over === c.a.endId ? c.b : c.a;
        if (!topSegs.some((s) => s.id === under.id)) return null;
        const pt = crossingPt(c);
        return <circle key={`mask-${c.key}`} cx={pt.x} cy={pt.y} r={9} className="cross-mask" />;
      })}
      {crossings.map((c) => {
        const over = c.over === c.a.endId ? c.a : c.b;
        const [p, q] = segEndpoints(over, foot);
        return (
          <line
            key={`over-${c.key}`}
            x1={p.x}
            y1={p.y}
            x2={q.x}
            y2={q.y}
            stroke={END_COLORS[over.endId]}
            strokeWidth={widthOf(over)}
            strokeLinecap="round"
            opacity={dim(over)}
          />
        );
      })}

      {/* 交叉标记: 可点; 预览中区分将消失 / 新增 */}
      {crossings.map((c) => {
        const pt = crossingPt(c);
        const removed = removedKeys.has(c.key);
        const added = addedKeys.has(c.key);
        const acked = acknowledged.includes(c.key);
        const cls = removed ? (acked ? 'cross-mark cross-removed acked' : 'cross-mark cross-removed') : added ? 'cross-mark cross-added' : 'cross-mark';
        return (
          <g
            key={`mark-${c.key}`}
            className={cls}
            onClick={() => props.onCrossingClick(c, removed)}
          >
            <circle cx={pt.x} cy={pt.y} r={13} className="cross-hit" />
            <circle cx={pt.x} cy={pt.y} r={6} className="cross-dot" />
            {removed && <text x={pt.x} y={pt.y + 3.5} className="cross-glyph" textAnchor="middle">×</text>}
            {added && <text x={pt.x} y={pt.y + 3.5} className="cross-glyph plus" textAnchor="middle">+</text>}
            <title>
              {removed
                ? `该交叉将无法保留（${c.a.endId} 与 ${c.b.endId}），点击${acked ? '取消标记' : '确认舍弃'}`
                : added
                  ? `改动后新增交叉，当前 ${c.over} 端压线`
                  : `交叉：${c.a.endId} 与 ${c.b.endId}，当前 ${c.over} 端压在上方，点击调换`}
            </title>
          </g>
        );
      })}

      {/* 方向绕反提示 */}
      {[...warnings.entries()].map(([passId, msg]) => {
        const s = passSegments.find((x) => x.refId === passId);
        if (!s) return null;
        const [p, q] = segEndpoints(s, foot);
        const m = mid(p, q);
        return (
          <g key={`warn-${passId}`} className="warn-mark">
            <circle cx={m.x} cy={m.y} r={10} />
            <text x={m.x} y={m.y + 4} textAnchor="middle" className="warn-glyph">
              !
            </text>
            <title>{msg}</title>
          </g>
        );
      })}

      {/* 孔位 */}
      {Array.from({ length: rows }, (_, r) =>
        (['A', 'B'] as Column[]).map((col) => {
          const hole: HoleId = { col, row: r };
          const p = holeXY(hole, foot);
          const action = holeAction.get(holeKey(hole));
          const isLifted = lifted && liftedHoles.has(holeKey(hole));
          const previewTarget =
            pending?.kind === 'insert' && sameHole(pending.draft.to, hole);
          return (
            <g
              key={holeKey(hole)}
              className="hole"
              onClick={() => props.onHoleClick?.(hole)}
            >
              {isLifted && <circle cx={p.x} cy={p.y} r={14} className="hole-lift-ring" stroke={END_COLORS[lifted]} />}
              {previewTarget && <circle cx={p.x} cy={p.y} r={14} className="hole-target-ring" />}
              <circle cx={p.x} cy={p.y} r={9} className="hole-dot" />
              {action && (
                <polygon
                  points={
                    action.dir === 'up'
                      ? `${p.x},${p.y - 4.5} ${p.x - 4},${p.y + 3} ${p.x + 4},${p.y + 3}`
                      : `${p.x},${p.y + 4.5} ${p.x - 4},${p.y - 3} ${p.x + 4},${p.y - 3}`
                  }
                  fill={END_COLORS[action.endId]}
                  className="dir-arrow"
                >
                  <title>{`${action.endId} 端${action.dir === 'up' ? '从孔下向上穿出' : '从孔上向下穿入'}`}</title>
                </polygon>
              )}
            </g>
          );
        }),
      )}

      {/* 两根线端的固定点与名称 */}
      {drawn.anchors.map((a) => {
        const p = holeXY(a.hole, foot);
        const outward = { x: p.x, y: p.y - 16 };
        return (
          <g
            key={`tag-${a.endId}`}
            className={`end-tag ${lifted === a.endId ? 'lifted' : ''}`}
            onClick={() => props.onToggleLift(a.endId)}
          >
            <line x1={p.x} y1={p.y - 8} x2={outward.x} y2={outward.y - 4} stroke={END_COLORS[a.endId]} strokeWidth={4} strokeLinecap="round" />
            <rect
              x={outward.x - 26}
              y={outward.y - 22}
              width={52}
              height={18}
              rx={9}
              fill={END_COLORS[a.endId]}
            />
            <text x={outward.x} y={outward.y - 9} textAnchor="middle" className="end-tag-text">
              {a.endId}端·{screenCol(a.endId, foot) === 0 ? '左' : '右'}
            </text>
            <title>{`点击${lifted === a.endId ? '放下' : '临时提起'} ${a.endId} 端，查看它经过的孔与回到起点的路线`}</title>
          </g>
        );
      })}

      {lifted && (
        <text x={w / 2} y={h - 8} className="lift-banner" textAnchor="middle">
          已临时提起 {lifted} 端：高亮孔位即它穿过的孔，彩色路线沿原路接回起点；再次点击线端标签放下
        </text>
      )}
    </svg>
  );
}
