import { useCallback, useMemo, useRef } from 'react';
import type { HandleKind, LayerKind, Plan } from '../lib/types';
import type { Arc } from '../lib/geometry';
import { arcEnd, norm } from '../lib/geometry';
import { LANDMARKS } from '../lib/landmarks';
import { applySnap, createSnapSession, type SnapSession } from '../lib/snapping';
import {
  angleFromPoint,
  annularSectorPath,
  CENTER,
  midRadius,
  openArcPath,
  polar,
  RING_CANDIDATE_IN,
  RING_CANDIDATE_OUT,
  RING_OCCLUSION_IN,
  RING_OCCLUSION_OUT,
  VIEW_SIZE,
} from '../lib/ringGeometry';

interface AzimuthRingProps {
  plan: Plan;
  highlight: Arc | null;
  onMoveHandle: (layer: LayerKind, index: number, handle: HandleKind, angle: number) => void;
  onShiftArc: (layer: LayerKind, index: number, delta: number) => void;
  onSelect: (layer: LayerKind, index: number, handle: HandleKind) => void;
  onAddArc: (layer: LayerKind, arc: Arc) => void;
}

interface DragTarget {
  layer: LayerKind;
  index: number;
  kind: HandleKind | 'body';
  startAngle: number;
  pointerStart: number;
  moved: boolean;
}

const HANDLE_R = 9;
const NUDGE_STEP = 1;
const NUDGE_STEP_FINE = 0.5;

function ringRadii(layer: LayerKind) {
  return layer === 'occlusion'
    ? { rIn: RING_OCCLUSION_IN, rOut: RING_OCCLUSION_OUT }
    : { rIn: RING_CANDIDATE_IN, rOut: RING_CANDIDATE_OUT };
}

export function AzimuthRing({
  plan,
  highlight,
  onMoveHandle,
  onShiftArc,
  onSelect,
  onAddArc,
}: AzimuthRingProps) {
  const svgRef = useRef<SVGSVGElement>(null);
  const dragRef = useRef<DragTarget | null>(null);
  const snapSessions = useRef(new Map<string, SnapSession>());

  const getSnapSession = (layer: LayerKind, index: number, handle: HandleKind): SnapSession => {
    const key = `${layer}:${index}:${handle}`;
    let s = snapSessions.current.get(key);
    if (!s) {
      s = createSnapSession();
      snapSessions.current.set(key, s);
    }
    return s;
  };

  const localPoint = useCallback((e: { clientX: number; clientY: number }) => {
    const svg = svgRef.current;
    if (!svg) return { x: 0, y: 0 };
    const rect = svg.getBoundingClientRect();
    return {
      x: ((e.clientX - rect.left) / rect.width) * VIEW_SIZE,
      y: ((e.clientY - rect.top) / rect.height) * VIEW_SIZE,
    };
  }, []);

  const handlePointerDown = useCallback(
    (e: React.PointerEvent<SVGGElement>) => {
      const target = (e.target as Element).closest('[data-drag]') as Element | null;
      if (!target) return;
      e.preventDefault();
      (e.currentTarget as SVGGElement).setPointerCapture(e.pointerId);
      const layer = target.getAttribute('data-layer') as LayerKind;
      const index = Number(target.getAttribute('data-index'));
      const kind = target.getAttribute('data-kind') as HandleKind | 'body';
      const pt = localPoint(e);
      dragRef.current = {
        layer,
        index,
        kind,
        startAngle: 0,
        pointerStart: angleFromPoint(pt.x, pt.y),
        moved: false,
      };
      onSelect(layer, index, kind === 'body' ? plan.selectedHandle : kind);
    },
    [localPoint, onSelect, plan.selectedHandle],
  );

  const handlePointerMove = useCallback(
    (e: React.PointerEvent<SVGGElement>) => {
      const drag = dragRef.current;
      if (!drag) return;
      const pt = localPoint(e);
      const pointerAngle = angleFromPoint(pt.x, pt.y);

      if (drag.kind === 'body') {
        if (!drag.moved) {
          const arc = (drag.layer === 'candidate' ? plan.candidates : plan.occlusions)[drag.index];
          drag.startAngle = arc.start;
          drag.moved = true;
        }
        let delta = pointerAngle - drag.pointerStart;
        if (delta > 180) delta -= 360;
        if (delta < -180) delta += 360;
        onShiftArc(drag.layer, drag.index, delta);
        return;
      }

      const raw = pointerAngle;
      const session = getSnapSession(drag.layer, drag.index, drag.kind);
      const { angle } = applySnap(raw, plan.snapEnabled, session);
      drag.moved = true;
      onMoveHandle(drag.layer, drag.index, drag.kind, angle);
    },
    [localPoint, onMoveHandle, onShiftArc, plan.candidates, plan.occlusions, plan.snapEnabled],
  );

  const endDrag = useCallback(() => {
    dragRef.current = null;
    // 吸附迟滞只在一次连续拖拽内有效；松手后下次手势（含键盘）从干净状态开始
    snapSessions.current.clear();
  }, []);

  const handleDoubleClick = useCallback(
    (e: React.MouseEvent<SVGGElement>) => {
      const target = (e.target as Element).closest('[data-track]') as Element | null;
      if (!target) return;
      const layer = target.getAttribute('data-layer') as LayerKind;
      const pt = localPoint(e);
      const angle = angleFromPoint(pt.x, pt.y);
      const span = 40;
      onAddArc(layer, { start: norm(angle - span / 2), span });
    },
    [localPoint, onAddArc],
  );

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent<SVGSVGElement>) => {
      const fine = e.altKey ? NUDGE_STEP_FINE : NUDGE_STEP;
      const map: Record<string, number> = {
        ArrowRight: fine,
        ArrowUp: fine,
        ArrowLeft: -fine,
        ArrowDown: -fine,
      };
      const step = map[e.key];
      if (step === undefined) return;
      e.preventDefault();
      const { selectedLayer, selectedArcIndex, selectedHandle } = plan;
      const list = selectedLayer === 'candidate' ? plan.candidates : plan.occlusions;
      const arc = list[selectedArcIndex];
      if (!arc) return;
      if (e.shiftKey) {
        onShiftArc(selectedLayer, selectedArcIndex, step);
        return;
      }
      // 键盘为精确细调，绕过吸附，避免在界标附近被弹回
      const base = selectedHandle === 'start' ? arc.start : arcEnd(arc);
      onMoveHandle(selectedLayer, selectedArcIndex, selectedHandle, norm(base + step));
    },
    [plan, onMoveHandle, onShiftArc],
  );

  const ticks = useMemo(() => Array.from({ length: 72 }, (_, i) => i * 5), []);
  const degreeLabels = useMemo(() => [0, 45, 90, 135, 180, 225, 270, 315], []);

  const renderLayer = (layer: LayerKind, arcs: Arc[]) => {
    const { rIn, rOut } = ringRadii(layer);
    const rMid = midRadius(rIn, rOut);
    const isSelectedLayer = plan.selectedLayer === layer;
    return arcs.map((arc, index) => {
      const selected = isSelectedLayer && plan.selectedArcIndex === index;
      const path = annularSectorPath(arc, rIn, rOut, 1.2);
      const startPos = polar(arc.start, rMid);
      const endPos = polar(arcEnd(arc), rMid);
      return (
        <g key={`${layer}-${index}`} className="arc-group">
          <path
            d={path}
            data-drag=""
            data-layer={layer}
            data-index={index}
            data-kind="body"
            className={`sector sector-${layer}${selected ? ' is-selected' : ''}`}
          />
          {selected && (
            <path d={openArcPath(arc, rMid)} className={`sector-outline sector-outline-${layer}`} />
          )}
          {(['start', 'end'] as HandleKind[]).map((handle) => {
            const pos = handle === 'start' ? startPos : endPos;
            const handleSelected = selected && plan.selectedHandle === handle;
            return (
              <g key={handle}>
                <circle
                  cx={pos.x}
                  cy={pos.y}
                  r={HANDLE_R + 6}
                  data-drag=""
                  data-layer={layer}
                  data-index={index}
                  data-kind={handle}
                  className="handle-hit"
                />
                <circle
                  cx={pos.x}
                  cy={pos.y}
                  r={HANDLE_R}
                  data-drag=""
                  data-layer={layer}
                  data-index={index}
                  data-kind={handle}
                  className={`handle handle-${layer}${handleSelected ? ' is-active' : ''}`}
                />
              </g>
            );
          })}
        </g>
      );
    });
  };

  const { rIn: cIn, rOut: cOut } = ringRadii('candidate');
  const { rIn: oIn, rOut: oOut } = ringRadii('occlusion');

  return (
    <svg
      ref={svgRef}
      viewBox={`0 0 ${VIEW_SIZE} ${VIEW_SIZE}`}
      className="azimuth-ring"
      role="application"
      aria-label="方位环：拖动候选窗口与遮挡的端点，方向键细调"
      tabIndex={0}
      onKeyDown={handleKeyDown}
    >
      <defs>
        <pattern id="occlusion-hatch" width="8" height="8" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
          <rect width="8" height="8" className="hatch-bg" />
          <line x1="0" y1="0" x2="0" y2="8" className="hatch-line" />
        </pattern>
      </defs>

      <g
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onDoubleClick={handleDoubleClick}
      >
        {/* 底盘刻度 */}
        <circle cx={CENTER} cy={CENTER} r={RING_OCCLUSION_IN - 26} className="ring-base" />
        {ticks.map((t) => {
          const major = t % 30 === 0;
          const p1 = polar(t, RING_OCCLUSION_IN - 30);
          const p2 = polar(t, RING_OCCLUSION_IN - (major ? 40 : 35));
          return (
            <line
              key={t}
              x1={p1.x}
              y1={p1.y}
              x2={p2.x}
              y2={p2.y}
              className={major ? 'tick tick-major' : 'tick'}
            />
          );
        })}
        {degreeLabels.map((d) => {
          const p = polar(d, RING_OCCLUSION_IN - 58);
          return (
            <text key={d} x={p.x} y={p.y} className="degree-label" textAnchor="middle" dominantBaseline="central">
              {d}°
            </text>
          );
        })}

        {/* 0° 正上方基准线（角度文字已在内圈刻度上，不重复标注） */}
        {(() => {
          const p1 = polar(0, RING_OCCLUSION_IN - 44);
          const p2 = polar(0, RING_CANDIDATE_OUT + 14);
          return <line x1={p1.x} y1={p1.y} x2={p2.x} y2={p2.y} className="zero-line" />;
        })()}

        {/* 双击新建的命中轨道 */}
        <circle cx={CENTER} cy={CENTER} r={midRadius(oIn, oOut)} className="track-hit" data-track="" data-layer="occlusion" />
        <circle cx={CENTER} cy={CENTER} r={midRadius(cIn, cOut)} className="track-hit" data-track="" data-layer="candidate" />

        {/* 遮挡层（内圈，红 + 斜线） */}
        {renderLayer('occlusion', plan.occlusions)}

        {/* 候选层（外圈，蓝） */}
        {renderLayer('candidate', plan.candidates)}

        {/* 列表高亮的单段（黄色描边，画在最上层） */}
        {highlight && (
          <path
            d={annularSectorPath(highlight, RING_CANDIDATE_IN - 6, RING_CANDIDATE_OUT + 6, 0)}
            className="highlight-sector"
          />
        )}

        {/* 界标（吸附提示）：正交点位用刻度，景物点位带名称 */}
        {LANDMARKS.map((lm) => {
          const p1 = polar(lm.angle, RING_CANDIDATE_OUT + 6);
          const p2 = polar(lm.angle, RING_CANDIDATE_OUT + (lm.kind === 'cardinal' ? 12 : 16));
          if (lm.kind === 'cardinal') {
            return (
              <line
                key={lm.angle}
                x1={p1.x}
                y1={p1.y}
                x2={p2.x}
                y2={p2.y}
                className="landmark landmark-cardinal"
              />
            );
          }
          const lp = polar(lm.angle, RING_CANDIDATE_OUT + 26);
          return (
            <g key={lm.angle} className="landmark landmark-scene">
              <line x1={p1.x} y1={p1.y} x2={p2.x} y2={p2.y} />
              <text
                x={lp.x}
                y={lp.y}
                className="landmark-label"
                textAnchor="middle"
                dominantBaseline="central"
              >
                {lm.label}
              </text>
            </g>
          );
        })}
      </g>
    </svg>
  );
}
