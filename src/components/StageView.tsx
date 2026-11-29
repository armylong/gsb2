import { useMemo, useRef } from 'react';
import type { Frame, Routine, Timeline, Vec } from '../types';
import { samePos } from '../model/geometry';
import { dancerRoute } from '../model/timeline';

export type StageMode = 'play' | 'edit-formation' | 'edit-waypoint';

interface StageViewProps {
  routine: Routine;
  timeline: Timeline;
  frame: Frame | null;
  mode: StageMode;
  editingFormationId: string | null;
  editingSegmentId: string | null;
  passId: string;
  mirrored: boolean;
  selectedDancerId: string | null;
  conflictsAtFrame: Timeline['conflicts'];
  onSelectDancer: (id: string | null) => void;
  onStageClick: (pos: Vec) => void;
  onDragDancer: (dancerId: string, pos: Vec, ended: boolean) => void;
  onDragWaypoint: (waypointId: string, pos: Vec, ended: boolean) => void;
}

const PAD = 46;
const AUDIENCE_H = 30;

export function StageView(props: StageViewProps) {
  const {
    routine,
    timeline,
    frame,
    mode,
    editingFormationId,
    editingSegmentId,
    mirrored,
    selectedDancerId,
    conflictsAtFrame,
  } = props;
  const svgRef = useRef<SVGSVGElement>(null);
  const dragRef = useRef<{ kind: 'dancer' | 'waypoint'; id: string } | null>(null);

  // 舞台坐标 -> 屏幕。镜像只翻转屏幕投影,舞台方位标注绑定物理边不动。
  const project = (p: Vec, w: number, h: number) => {
    const floorH = h - PAD * 2 - AUDIENCE_H;
    const cx = w / 2;
    const cy = PAD + floorH / 2;
    const scale = Math.min((w - PAD * 2) / 2.4, floorH / 2.4);
    const sx = mirrored ? -1 : 1;
    return { x: cx + p.x * scale * sx, y: cy - p.y * scale };
  };

  const unproject = (clientX: number, clientY: number, w: number, h: number): Vec => {
    const floorH = h - PAD * 2 - AUDIENCE_H;
    const cx = w / 2;
    const cy = PAD + floorH / 2;
    const scale = Math.min((w - PAD * 2) / 2.4, floorH / 2.4);
    const rect = svgRef.current!.getBoundingClientRect();
    const sx = (clientX - rect.left) * (w / rect.width) - cx;
    const sy = (clientY - rect.top) * (h / rect.height) - cy;
    const dir = mirrored ? -1 : 1;
    return {
      x: Math.max(-1.1, Math.min(1.1, (sx / scale) * dir)),
      y: Math.max(-1.1, Math.min(1.1, -sy / scale)),
    };
  };

  const size = useMemo(() => ({ w: 720, h: 520 }), []);
  const { w, h } = size;
  const floorH = h - PAD * 2 - AUDIENCE_H;
  const floorTop = PAD;
  const floorBottom = PAD + floorH;
  const floorLeft = PAD;
  const floorRight = w - PAD;

  const toScreen = (p: Vec) => project(p, w, h);

  // 选中者的跨段路线
  const routePoints = useMemo(() => {
    if (!selectedDancerId) return [];
    return dancerRoute(routine, timeline, selectedDancerId)
      .filter((p) => p.pos)
      .map((p) => ({ ...p, pos: p.pos as Vec }));
  }, [selectedDancerId, routine, timeline]);

  // 当前段所有人的走位折线(含中途站)
  const segmentPolylines = useMemo(() => {
    if (!frame || mode !== 'play') return [];
    const seg = routine.segments.find((s) => s.id === frame.segmentId);
    if (!seg) return [];
    const passFrames = timeline.frames.filter(
      (f) => f.passId === frame.passId && f.segmentId === frame.segmentId && f.kind === 'move',
    );
    return routine.dancers
      .map((d) => {
        const pts = passFrames
          .map((f) => ({ f, df: f.dancers[d.id] }))
          .filter((x) => x.df.pos)
          .map((x) => toScreen(x.df.pos!));
        return { dancerId: d.id, color: d.color, pts };
      })
      .filter((x) => x.pts.length > 1);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [frame, timeline, routine, mirrored]);

  // 编辑队形时展示的站位
  const editingFormation = editingFormationId
    ? routine.formations.find((f) => f.id === editingFormationId)
    : null;
  const editingSegment = editingSegmentId
    ? routine.segments.find((s) => s.id === editingSegmentId)
    : null;

  const dots: { id: string; pos: Vec; opacity: number; source?: string; status?: string }[] = [];
  if (mode === 'play' && frame) {
    for (const d of routine.dancers) {
      const df = frame.dancers[d.id];
      if (df?.pos) {
        dots.push({ id: d.id, pos: df.pos, opacity: 1, status: df.status, source: df.source });
      }
    }
  } else if (mode === 'edit-formation' && editingFormation) {
    for (const [id, pos] of Object.entries(editingFormation.positions)) {
      dots.push({ id, pos, opacity: 1 });
    }
  }

  const conflictPairs = new Set(conflictsAtFrame.map((c) => [c.a, c.b].sort().join('|')));
  const conflictDancerIds = new Set(conflictsAtFrame.flatMap((c) => [c.a, c.b]));

  const handlePointerDown = (kind: 'dancer' | 'waypoint', id: string) => (e: React.PointerEvent) => {
    if (mode === 'play') {
      props.onSelectDancer(id);
      return;
    }
    e.preventDefault();
    (e.target as Element).setPointerCapture(e.pointerId);
    dragRef.current = { kind, id };
  };

  const handlePointerMove = (e: React.PointerEvent) => {
    if (!dragRef.current) return;
    const pos = unproject(e.clientX, e.clientY, w, h);
    if (dragRef.current.kind === 'dancer') {
      props.onDragDancer(dragRef.current.id, pos, false);
    } else {
      props.onDragWaypoint(dragRef.current.id, pos, false);
    }
  };

  const handlePointerUp = (e: React.PointerEvent) => {
    if (!dragRef.current) return;
    const pos = unproject(e.clientX, e.clientY, w, h);
    if (dragRef.current.kind === 'dancer') {
      props.onDragDancer(dragRef.current.id, pos, true);
    } else {
      props.onDragWaypoint(dragRef.current.id, pos, true);
    }
    dragRef.current = null;
  };

  const gridLines = [];
  for (let x = -1; x <= 1; x += 0.5) {
    const p1 = toScreen({ x, y: -1 });
    const p2 = toScreen({ x, y: 1 });
    gridLines.push(<line key={`v${x}`} x1={p1.x} y1={p1.y} x2={p2.x} y2={p2.y} />);
  }
  for (let y = -1; y <= 1; y += 0.5) {
    const p1 = toScreen({ x: -1, y });
    const p2 = toScreen({ x: 1, y });
    gridLines.push(<line key={`h${y}`} x1={p1.x} y1={p1.y} x2={p2.x} y2={p2.y} />);
  }

  const dancerById = new Map(routine.dancers.map((d) => [d.id, d]));

  return (
    <div className="stage-wrap">
      <svg
        ref={svgRef}
        className="stage-svg"
        viewBox={`0 0 ${w} ${h}`}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onClick={(e) => {
          if (dragRef.current) return;
          if (mode === 'edit-waypoint' && editingSegment) {
            props.onStageClick(unproject(e.clientX, e.clientY, w, h));
          }
        }}
      >
        {/* 观众区:永远在台口一侧 */}
        <rect
          className="audience-band"
          x={floorLeft}
          y={floorBottom + 6}
          width={floorRight - floorLeft}
          height={AUDIENCE_H - 10}
          rx={6}
        />
        <text className="stage-label" x={w / 2} y={floorBottom + 20} textAnchor="middle">
          观众席{mirrored ? '(当前为后台方向镜像视图)' : ''}
        </text>

        {/* 台面 */}
        <rect className="stage-floor" x={floorLeft} y={floorTop} width={floorRight - floorLeft} height={floorBottom - floorTop} rx={8} />
        <g className="stage-grid">{gridLines}</g>

        {/* 固定舞台方位标注:绑定物理边,镜像不换字 */}
        <text className="stage-label" x={floorLeft + 8} y={floorTop + 16}>舞台左</text>
        <text className="stage-label" x={floorRight - 8} y={floorTop + 16} textAnchor="end">舞台右</text>
        <text className="stage-label" x={w / 2} y={floorTop - 8} textAnchor="middle">台后</text>
        <text className="stage-label" x={w / 2} y={floorBottom - 6} textAnchor="middle">台口</text>

        {/* 边界入口 */}
        {routine.boundaries.map((b) => {
          const p = toScreen(b.pos);
          return (
            <g key={b.id}>
              <rect className="boundary-mark" x={p.x - 6} y={p.y - 6} width={12} height={12} rx={2} />
              <text className="boundary-label" x={p.x} y={p.y - 10} textAnchor="middle">{b.name}</text>
            </g>
          );
        })}

        {/* 段内走位折线 */}
        {segmentPolylines.map((line) => (
          <polyline
            key={line.dancerId}
            className="route-line"
            points={line.pts.map((p) => `${p.x},${p.y}`).join(' ')}
            stroke={line.color}
            opacity={selectedDancerId && selectedDancerId !== line.dancerId ? 0.15 : 0.7}
          />
        ))}

        {/* 选中者跨段完整路线 */}
        {routePoints.length > 1 && (
          <polyline
            className="route-line"
            points={routePoints.map((p) => {
              const s = toScreen(p.pos);
              return `${s.x},${s.y}`;
            }).join(' ')}
            stroke={dancerById.get(selectedDancerId!)?.color}
            strokeWidth={3}
            opacity={0.95}
          />
        )}

        {/* 中途站编辑模式:已有站点 */}
        {mode === 'edit-waypoint' &&
          editingSegment &&
          editingSegment.waypoints.map((wp) => {
            const p = toScreen(wp.pos);
            const d = dancerById.get(wp.dancerId);
            return (
              <g key={wp.id}>
                <rect
                  className="waypoint-diamond"
                  x={p.x - 7}
                  y={p.y - 7}
                  width={14}
                  height={14}
                  rx={2}
                  transform={`rotate(45 ${p.x} ${p.y})`}
                  fill={d?.color ?? '#888'}
                  onPointerDown={handlePointerDown('waypoint', wp.id)}
                />
                <text className="dancer-label" x={p.x} y={p.y + 3}>{wp.dancerId}{wp.atBeat}</text>
              </g>
            );
          })}

        {/* 圆点(人) */}
        {dots.map((dot) => {
          const d = dancerById.get(dot.id)!;
          const p = toScreen(dot.pos);
          const isConflict = conflictDancerIds.has(dot.id);
          const selected = selectedDancerId === dot.id;
          return (
            <g key={dot.id}>
              {isConflict && <circle className="conflict-ring" cx={p.x} cy={p.y} r={17} />}
              <circle
                className={`dancer-dot ${selected ? 'selected' : ''} ${dot.status === 'off' ? 'offstage' : ''}`}
                cx={p.x}
                cy={p.y}
                r={selected ? 13 : 11}
                fill={d.color}
                onPointerDown={handlePointerDown('dancer', dot.id)}
              />
              <text className="dancer-label" x={p.x} y={p.y + 4}>{d.name}</text>
            </g>
          );
        })}

        {/* 冲突文字标注:哪两人 */}
        {conflictsAtFrame.map((c, i) => {
          const pa = frame?.dancers[c.a]?.pos;
          if (!pa) return null;
          const p = toScreen(pa);
          return (
            <text key={i} className="danger-text" x={p.x} y={p.y - 22} textAnchor="middle" fontSize={12} fill="#ff6b6b">
              {c.a}×{c.b}
            </text>
          );
        })}
      </svg>

      <div className="legend">
        <span style={{ color: 'var(--text)' }}>圆点=人(颜色固定到人)</span>
        <span style={{ color: 'var(--danger)' }}>红圈=同拍过近</span>
        <span style={{ color: 'var(--ok)' }}>方块=边界入口</span>
        <span>虚线=走位路线{selectedDancerId ? `(加粗为 ${selectedDancerId} 的跨段路线)` : ''}</span>
        {conflictPairs.size > 0 && (
          <span className="danger-text">本拍冲突:{[...conflictPairs].map((p) => p.replace('|', '×')).join('、')}</span>
        )}
      </div>
    </div>
  );
}
