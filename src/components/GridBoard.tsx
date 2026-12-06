import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  Attempt,
  CharacterDef,
  EvalResult,
  Point,
  ReplayRequest,
  RuleProfile,
  StrokeDef,
} from '../types';
import { GRID, isValidTrace, pathLength, resample } from '../lib/geometry';

const INK = '#2b2620';
const GUIDE = '#c3b69e';
const PAPER = '#fffdf7';
const CINNABAR = '#b03a2e';
const BLUE = '#1d4ed8';
const AMBER = '#b45309';
const JADE = '#0f766e';

interface ViewBox {
  x: number;
  y: number;
  w: number;
  h: number;
}
const BASE_VB: ViewBox = { x: 0, y: 0, w: 100, h: 100 };
const MIN_W = 28;
const MAX_W = 120;

function clampVb(v: ViewBox): ViewBox {
  const w = Math.min(MAX_W, Math.max(MIN_W, v.w));
  const h = w;
  // 视图尽量保持在 0..100 坐标世界内：放大时居中区域不越界，缩小时四周留少量边
  const x = Math.min(100 - w, Math.max(0, v.x));
  const y = Math.min(100 - h, Math.max(0, v.y));
  return { x, y, w, h };
}

function toneColor(tone?: ReplayRequest['tone']): string {
  if (tone === 'cinnabar') return CINNABAR;
  if (tone === 'blue') return BLUE;
  return INK;
}

/** 回放层：沿轨迹动画展示落笔、行进方向、抬笔 */
function ReplayLayer({ req }: { req: ReplayRequest }) {
  const [prog, setProg] = useState(0);
  const rafRef = useRef<number | null>(null);
  const color = toneColor(req.tone);
  const samples = useMemo(() => resample(req.points, 140), [req.points]);

  useEffect(() => {
    const len = pathLength(req.points);
    const dur = Math.min(2600, 750 + len * 15);
    const t0 = performance.now();
    const tick = (t: number) => {
      const p = Math.min(1, (t - t0) / dur);
      setProg(p);
      if (p < 1) rafRef.current = requestAnimationFrame(tick);
    };
    rafRef.current = requestAnimationFrame(tick);
    return () => {
      if (rafRef.current != null) cancelAnimationFrame(rafRef.current);
    };
  }, [req.nonce, req.points]);

  const lastIdx = samples.length - 1;
  const headIdx = Math.max(1, Math.min(lastIdx, Math.floor(prog * lastIdx)));
  const traveled = samples.slice(0, headIdx + 1);
  const pen = samples[headIdx];
  const start = samples[0];
  const end = samples[lastIdx];
  const finished = prog >= 1;

  const arrowAt = (frac: number) => {
    const idx = Math.floor(frac * lastIdx);
    const p = samples[idx];
    const p2 = samples[Math.min(lastIdx, idx + 2)];
    const ang = Math.atan2(p2.y - p.y, p2.x - p.x);
    const s = 3.1;
    const a1 = ang + Math.PI - 0.5;
    const a2 = ang - Math.PI + 0.5;
    return (
      <path
        key={frac}
        d={`M ${(p.x + Math.cos(a1) * s).toFixed(2)} ${(p.y + Math.sin(a1) * s).toFixed(2)} L ${p.x.toFixed(2)} ${p.y.toFixed(2)} L ${(p.x + Math.cos(a2) * s).toFixed(2)} ${(p.y + Math.sin(a2) * s).toFixed(2)}`}
        fill="none"
        stroke={color}
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
        opacity={frac <= prog ? 0.95 : 0}
      />
    );
  };

  return (
    <g style={{ pointerEvents: 'none' }}>
      <polyline
        points={samples.map((p) => `${p.x},${p.y}`).join(' ')}
        fill="none"
        stroke={color}
        strokeWidth="2.6"
        strokeLinecap="round"
        strokeLinejoin="round"
        opacity="0.16"
      />
      <polyline
        points={traveled.map((p) => `${p.x},${p.y}`).join(' ')}
        fill="none"
        stroke={color}
        strokeWidth="4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      {arrowAt(0.3) && arrowAt(0.68)}
      {/* 落笔点 */}
      <circle cx={start.x} cy={start.y} r="2.9" fill={CINNABAR} />
      <circle cx={start.x} cy={start.y} r="2.9" fill="none" stroke={CINNABAR} strokeWidth="1">
        <animate attributeName="r" values="2.9;7;2.9" dur="1.4s" repeatCount="indefinite" />
        <animate attributeName="opacity" values="0.8;0;0.8" dur="1.4s" repeatCount="indefinite" />
      </circle>
      <text x={start.x + 5.5} y={start.y - 4.5} fontSize="4.6" fontWeight="700" fill={CINNABAR}>
        落笔
      </text>
      {/* 行进中的笔 */}
      {!finished && (
        <g>
          <circle cx={pen.x} cy={pen.y} r="3.6" fill={PAPER} stroke={color} strokeWidth="1.8" />
          <circle cx={pen.x} cy={pen.y} r="1.7" fill={color} />
        </g>
      )}
      {/* 抬笔点 */}
      {finished && (
        <g>
          <circle cx={end.x} cy={end.y} r="3.4" fill="none" stroke={CINNABAR} strokeWidth="1.6" />
          <text x={end.x + 5.5} y={end.y + 8} fontSize="4.6" fontWeight="700" fill={CINNABAR}>
            抬笔
          </text>
        </g>
      )}
    </g>
  );
}

function StrokeNumberBadge({ stroke, state }: { stroke: StrokeDef; state: 'done' | 'focus' | 'allowed' | 'guide' }) {
  const p = stroke.labelAt ?? stroke.nodes[0];
  const fill = state === 'done' ? INK : state === 'focus' ? BLUE : PAPER;
  const textFill = state === 'done' || state === 'focus' ? '#fff' : CINNABAR;
  const strokeColor = state === 'focus' ? BLUE : state === 'done' ? INK : CINNABAR;
  return (
    <g style={{ pointerEvents: 'none' }}>
      {state === 'focus' && (
        <circle cx={p.x} cy={p.y} r="5.0" fill="none" stroke={BLUE} strokeWidth="1.1" opacity="0.55">
          <animate attributeName="r" values="4.4;7.6;4.4" dur="1.6s" repeatCount="indefinite" />
          <animate attributeName="opacity" values="0.7;0;0.7" dur="1.6s" repeatCount="indefinite" />
        </circle>
      )}
      <circle cx={p.x} cy={p.y} r="4.1" fill={fill} stroke={strokeColor} strokeWidth="1" />
      <text x={p.x} y={p.y + 1.7} textAnchor="middle" fontSize="4.9" fontWeight="800" fill={textFill}>
        {stroke.index}
      </text>
    </g>
  );
}

export interface GridBoardProps {
  char: CharacterDef;
  attempts: Attempt[];
  evalResult: EvalResult;
  profile: RuleProfile;
  viewMode: 'practice' | 'single';
  singleStrokeId: string | null;
  diagonals: boolean;
  replay: ReplayRequest | null;
  onRequestReplay: (req: Omit<ReplayRequest, 'nonce'>) => void;
  onAddAttempt: (points: Point[]) => void;
  onSelectStroke: (id: string | null) => void;
  onToggleDiagonals: () => void;
}

export function GridBoard(props: GridBoardProps) {
  const {
    char,
    attempts,
    evalResult,
    profile,
    viewMode,
    singleStrokeId,
    diagonals,
    replay,
    onRequestReplay,
    onAddAttempt,
    onSelectStroke,
    onToggleDiagonals,
  } = props;

  const svgRef = useRef<SVGSVGElement | null>(null);
  const [vb, setVb] = useState<ViewBox>(BASE_VB);
  const vbRef = useRef(vb);
  vbRef.current = vb;
  const [panMode, setPanMode] = useState(false);
  const [live, setLive] = useState<Point[]>([]);
  const liveRef = useRef<Point[]>([]);
  const drawPointer = useRef<number | null>(null);
  const pointers = useRef(new Map<number, Point>());
  const pinchDist = useRef<number | null>(null);
  const panStart = useRef<{ cx: number; cy: number; vb: ViewBox } | null>(null);

  // 切换字时复位视图与临时状态
  useEffect(() => {
    setVb(BASE_VB);
    setLive([]);
    liveRef.current = [];
    drawPointer.current = null;
    pointers.current.clear();
    pinchDist.current = null;
    panStart.current = null;
  }, [char.id]);

  const toGrid = useCallback((clientX: number, clientY: number): Point => {
    const svg = svgRef.current;
    const v = vbRef.current;
    if (!svg) return { x: 0, y: 0 };
    const rect = svg.getBoundingClientRect();
    return {
      x: v.x + ((clientX - rect.left) / rect.width) * v.w,
      y: v.y + ((clientY - rect.top) / rect.height) * v.h,
    };
  }, []);

  const zoomAtClient = useCallback((clientX: number, clientY: number, factor: number) => {
    const f = toGrid(clientX, clientY);
    setVb((prev) => {
      const w = Math.min(MAX_W, Math.max(MIN_W, prev.w / factor));
      const nx = f.x - ((f.x - prev.x) * w) / prev.w;
      const ny = f.y - ((f.y - prev.y) * w) / prev.h;
      return clampVb({ x: nx, y: ny, w, h: w });
    });
  }, [toGrid]);

  // 滚轮缩放（非 passive，阻止页面滚动）
  useEffect(() => {
    const svg = svgRef.current;
    if (!svg) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      zoomAtClient(e.clientX, e.clientY, e.deltaY < 0 ? 1.12 : 1 / 1.12);
    };
    svg.addEventListener('wheel', onWheel, { passive: false });
    return () => svg.removeEventListener('wheel', onWheel);
  }, [zoomAtClient]);

  const zoomButton = (factor: number) => {
    const svg = svgRef.current;
    if (!svg) return;
    const r = svg.getBoundingClientRect();
    zoomAtClient(r.left + r.width / 2, r.top + r.height / 2, factor);
  };

  // ---------------- 指针 / 触屏手势 ----------------
  const onPointerDown = (e: React.PointerEvent<SVGSVGElement>) => {
    const svg = svgRef.current;
    if (!svg) return;
    svg.setPointerCapture(e.pointerId);
    const p = toGrid(e.clientX, e.clientY);
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (panMode) {
      panStart.current = { cx: e.clientX, cy: e.clientY, vb: vbRef.current };
      return;
    }
    if (viewMode !== 'practice') return;

    if (pointers.current.size === 2) {
      // 进入双指捏合：取消正在进行的单笔
      drawPointer.current = null;
      liveRef.current = [];
      setLive([]);
      const [a, b] = [...pointers.current.values()];
      pinchDist.current = Math.hypot(a.x - b.x, a.y - b.y);
      return;
    }
    if (pointers.current.size === 1) {
      drawPointer.current = e.pointerId;
      liveRef.current = [p];
      setLive([p]);
    }
  };

  const onPointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    if (pointers.current.has(e.pointerId)) {
      pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    }

    // 双指捏合缩放
    if (pointers.current.size >= 2 && pinchDist.current != null) {
      const [a, b] = [...pointers.current.values()];
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      const factor = d / pinchDist.current;
      if (Number.isFinite(factor) && factor > 0) zoomAtClient(mid.x, mid.y, factor);
      pinchDist.current = d;
      return;
    }

    // 平移
    if (panStart.current) {
      const svg = svgRef.current;
      if (svg) {
        const rect = svg.getBoundingClientRect();
        const start = panStart.current;
        const dx = ((e.clientX - start.cx) / rect.width) * start.vb.w;
        const dy = ((e.clientY - start.cy) / rect.height) * start.vb.h;
        setVb(clampVb({ ...start.vb, x: start.vb.x - dx, y: start.vb.y - dy }));
      }
      return;
    }

    if (drawPointer.current !== e.pointerId) return;
    const p = toGrid(e.clientX, e.clientY);
    const arr = liveRef.current;
    const last = arr[arr.length - 1];
    if (!last || Math.hypot(p.x - last.x, p.y - last.y) >= 0.35) {
      arr.push(p);
      setLive([...arr]);
    }
  };

  const finishPointer = (e: React.PointerEvent<SVGSVGElement>) => {
    pointers.current.delete(e.pointerId);
    if (pointers.current.size < 2) pinchDist.current = null;
    if (panStart.current && e.type === 'pointerup') panStart.current = null;

    if (drawPointer.current === e.pointerId) {
      const pts = liveRef.current;
      drawPointer.current = null;
      liveRef.current = [];
      setLive([]);
      if (isValidTrace(pts)) onAddAttempt(pts);
    }
  };

  // ---------------- 渲染数据 ----------------
  const doneSet = useMemo(() => new Set(evalResult.done), [evalResult.done]);
  const allowedSet = useMemo(() => new Set(evalResult.allowedNext), [evalResult.allowedNext]);
  const focusId = evalResult.focusStrokeId;
  const lastAttempt = attempts.length > 0 ? attempts[attempts.length - 1] : null;

  const singleStroke: StrokeDef | null =
    viewMode === 'single'
      ? char.strokes.find((s) => s.id === singleStrokeId) ?? char.strokes[0]
      : null;

  const replayCanonical = (s: StrokeDef) => {
    onRequestReplay({ points: s.nodes, title: `${char.char} 第${s.index}笔 ${s.name} 标准走向`, tone: 'ink' });
  };
  const replayLast = () => {
    if (lastAttempt) onRequestReplay({ points: lastAttempt.points, title: `最近一笔回放（${char.char}）`, tone: 'cinnabar' });
  };

  const strokePathD = (s: StrokeDef) =>
    s.nodes.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x.toFixed(2)} ${p.y.toFixed(2)}`).join(' ');

  const zoomPct = Math.round((100 / vb.w) * 100);

  return (
    <div className="board-card">
      <div className="board-toolbar">
        <div className="seg-group" role="tablist" aria-label="查看模式">
          <button
            className={viewMode === 'practice' ? 'seg-btn active' : 'seg-btn'}
            onClick={() => onSelectStroke(null)}
            title="在写字格中跟练：浅色为全部笔道，墨色为已完成部分"
          >
            ✎ 跟练比划
          </button>
          <button
            className={viewMode === 'single' ? 'seg-btn active' : 'seg-btn'}
            onClick={() => onSelectStroke(singleStrokeId ?? focusId ?? char.strokes[0].id)}
            title="单独查看一笔的起点、转折与终点"
          >
            🔍 单笔查看
          </button>
        </div>

        {viewMode === 'single' && (
          <div className="stroke-chips">
            {char.strokes.map((s) => (
              <button
                key={s.id}
                className={singleStroke?.id === s.id ? 'stroke-chip active' : 'stroke-chip'}
                onClick={() => onSelectStroke(s.id)}
                title={`第${s.index}笔 ${s.name}`}
              >
                {s.index}
              </button>
            ))}
            <button className="mini-btn" onClick={() => singleStroke && replayCanonical(singleStroke)}>
              ▶ 播放笔道
            </button>
          </div>
        )}

        <div className="zoom-group">
          <button className="icon-btn" onClick={() => zoomButton(1 / 1.2)} title="缩小">－</button>
          <span className="zoom-label">{zoomPct}%</span>
          <button className="icon-btn" onClick={() => zoomButton(1.2)} title="放大">＋</button>
          <button
            className={panMode ? 'icon-btn active' : 'icon-btn'}
            onClick={() => setPanMode((v) => !v)}
            title="平移画板（放大后拖动；也可用滚轮缩放、双指捏合）"
          >
            ✥
          </button>
          <button className="icon-btn" onClick={() => setVb(BASE_VB)} title="复位视图">⤢</button>
          <button className={diagonals ? 'icon-btn active' : 'icon-btn'} onClick={onToggleDiagonals} title="显示/隐藏米字对角线">
            ╳
          </button>
        </div>
      </div>

      <div className="board-wrap">
        <svg
          ref={svgRef}
          className={`grid-svg ${panMode ? 'pan-mode' : ''} ${viewMode === 'practice' ? 'draw-mode' : ''}`}
          viewBox={`${vb.x} ${vb.y} ${vb.w} ${vb.h}`}
          preserveAspectRatio="xMidYMid meet"
          style={{ touchAction: panMode ? 'auto' : 'none' }}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={finishPointer}
          onPointerCancel={finishPointer}
          onPointerLeave={(e) => {
            // 捕获指针时 leave 不触发收尾；未捕获场景兜底
            if (drawPointer.current === e.pointerId) finishPointer(e);
          }}
          role="img"
          aria-label={`${char.char}写字格，可沿笔道鼠标或触屏比划`}
        >
          {/* 纸底与田字格 */}
          <rect x={GRID.min} y={GRID.min} width={GRID.size} height={GRID.size} fill={PAPER} stroke={INK} strokeWidth="1.1" />
          <line x1={50} y1={GRID.min} x2={50} y2={GRID.max} stroke="#d3c8b2" strokeWidth="0.7" strokeDasharray="2.6 2.4" />
          <line x1={GRID.min} y1={50} x2={GRID.max} y2={50} stroke="#d3c8b2" strokeWidth="0.7" strokeDasharray="2.6 2.4" />
          {diagonals && (
            <g stroke="#e0d6c0" strokeWidth="0.6" strokeDasharray="2.2 2.6">
              <line x1={GRID.min} y1={GRID.min} x2={GRID.max} y2={GRID.max} />
              <line x1={GRID.max} y1={GRID.min} x2={GRID.min} y2={GRID.max} />
            </g>
          )}

          {viewMode === 'single' && singleStroke ? (
            <SingleStrokeLayer stroke={singleStroke} onReplay={() => replayCanonical(singleStroke)} />
          ) : (
            <>
              {/* 全部笔道底图（未完成部分保持浅色；已完成的被墨色覆盖） */}
              {char.strokes.map((s) => (
                <path
                  key={`guide-${s.id}`}
                  d={strokePathD(s)}
                  fill="none"
                  stroke={GUIDE}
                  strokeWidth="3"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  opacity={doneSet.has(s.id) ? 0.22 : 0.95}
                />
              ))}

              {/* 已完成部分：墨色（按认定笔道画标准形，实际比划可随时点回放查看） */}
              {char.strokes
                .filter((s) => doneSet.has(s.id))
                .map((s) => (
                  <path
                    key={`done-${s.id}`}
                    d={strokePathD(s)}
                    fill="none"
                    stroke={INK}
                    strokeWidth="4"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                ))}

              {/* 当前可写 / 主目标高亮 */}
              {char.strokes
                .filter((s) => !doneSet.has(s.id) && allowedSet.has(s.id))
                .map((s) => (
                  <path
                    key={`allow-${s.id}`}
                    d={strokePathD(s)}
                    fill="none"
                    stroke={s.id === focusId ? BLUE : JADE}
                    strokeWidth={s.id === focusId ? 1.6 : 1.3}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeDasharray={s.id === focusId ? '3.6 3' : '2.5 4'}
                    opacity={s.id === focusId ? 0.9 : 0.55}
                  />
                ))}

              {/* 编号徽章（位置可用 labelAt 避让） */}
              {char.strokes.map((s) => (
                <StrokeNumberBadge
                  key={`num-${s.id}`}
                  stroke={s}
                  state={doneSet.has(s.id) ? 'done' : s.id === focusId ? 'focus' : allowedSet.has(s.id) ? 'allowed' : 'guide'}
                />
              ))}

              {/* 正在书写的轨迹 */}
              {live.length > 0 && (
                <polyline
                  points={live.map((p) => `${p.x.toFixed(2)},${p.y.toFixed(2)}`).join(' ')}
                  fill="none"
                  stroke={BLUE}
                  strokeWidth="3.2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              )}
            </>
          )}

          {/* 回放层（两种模式都可播） */}
          {replay && <ReplayLayer key={replay.nonce} req={replay} />}
        </svg>

        {viewMode === 'practice' && attempts.length === 0 && live.length === 0 && (
          <div className="board-hint">沿蓝色虚线（当前建议笔）或任意浅色笔道按下并比划；支持鼠标与触屏</div>
        )}
        {viewMode === 'single' && (
          <div className="board-hint single-hint">
            第 {singleStroke?.index} 笔 · {singleStroke?.name}：
            <span className="marker-legend"><i className="dot start" />起点（落笔）</span>
            {singleStroke && singleStroke.nodes.length > 2 && (
              <span className="marker-legend"><i className="diamond turn" />转折 ×{singleStroke.nodes.length - 2}</span>
            )}
            <span className="marker-legend"><i className="ring end" />终点（抬笔）</span>
          </div>
        )}
      </div>

      <div className="board-footer">
        <div className="legend">
          <span><i className="swatch" style={{ background: INK }} />已完成</span>
          <span><i className="swatch dash" style={{ borderColor: BLUE }} />当前建议</span>
          <span><i className="swatch dash jade" style={{ borderColor: JADE }} />本解释可写</span>
          <span><i className="swatch" style={{ background: GUIDE }} />未写笔道</span>
          <span><i className="swatch" style={{ background: CINNABAR }} />反向/落笔标记</span>
        </div>
        <div className="board-actions">
          <button className="btn ghost" onClick={replayLast} disabled={!lastAttempt}>▶ 回放最近比划</button>
          <button
            className="btn ghost"
            onClick={() => focusId && replayCanonical(char.strokes.find((s) => s.id === focusId)!)}
            disabled={!focusId}
          >
            ▶ 回放建议笔走向
          </button>
        </div>
      </div>
      <div className="profile-mini">当前规则：<b>{profile.name}</b> · 缩放 {zoomPct}%（滚轮/双指可缩放，轨迹按格坐标对齐）</div>
    </div>
  );
}

/** 单笔查看层：放大展示一笔的起点、转折、终点与方向 */
function SingleStrokeLayer({ stroke, onReplay }: { stroke: StrokeDef; onReplay: () => void }) {
  const d = stroke.nodes.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x.toFixed(2)} ${p.y.toFixed(2)}`).join(' ');
  const turns = stroke.nodes.slice(1, -1);
  const start = stroke.nodes[0];
  const end = stroke.nodes[stroke.nodes.length - 1];
  return (
    <g>
      <path d={d} fill="none" stroke={GUIDE} strokeWidth="7" strokeLinecap="round" strokeLinejoin="round" opacity="0.5" />
      <path d={d} fill="none" stroke={BLUE} strokeWidth="4.2" strokeLinecap="round" strokeLinejoin="round" />
      {/* 方向箭头 */}
      {(() => {
        const n = stroke.nodes;
        const prev = n[n.length - 2];
        const ang = Math.atan2(end.y - prev.y, end.x - prev.x);
        const s = 4.4;
        const a1 = ang + Math.PI - 0.45;
        const a2 = ang - Math.PI + 0.45;
        return (
          <path
            d={`M ${(end.x + Math.cos(a1) * s).toFixed(1)} ${(end.y + Math.sin(a1) * s).toFixed(1)} L ${end.x} ${end.y} L ${(end.x + Math.cos(a2) * s).toFixed(1)} ${(end.y + Math.sin(a2) * s).toFixed(1)}`}
            fill="none"
            stroke={BLUE}
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        );
      })()}
      {/* 起点 */}
      <circle cx={start.x} cy={start.y} r="3.4" fill={CINNABAR} />
      <text x={start.x + 6} y={start.y - 5} fontSize="5.2" fontWeight="800" fill={CINNABAR}>起</text>
      {/* 转折点 */}
      {turns.map((t, i) => (
        <g key={i}>
          <rect x={t.x - 3} y={t.y - 3} width="6" height="6" transform={`rotate(45 ${t.x} ${t.y})`} fill="#fff" stroke={AMBER} strokeWidth="1.6" />
          <text x={t.x + 5.5} y={t.y - 4.5} fontSize="4.6" fontWeight="700" fill={AMBER}>折{i + 1}</text>
        </g>
      ))}
      {/* 终点 */}
      <circle cx={end.x} cy={end.y} r="3.6" fill={PAPER} stroke={CINNABAR} strokeWidth="2" />
      <text x={end.x + 6} y={end.y + 8} fontSize="5.2" fontWeight="800" fill={CINNABAR}>收</text>
      <g style={{ pointerEvents: 'none' }}>
        <text x="50" y="99" textAnchor="middle" fontSize="4.2" fill="#8a8175">
          {stroke.kind === 'heng' || stroke.kind === 'shu' ? '直笔，无转折' : `含 ${turns.length} 个转折/弯点`} · 点击格面或上方按钮播放运笔
        </text>
      </g>
      <title>{`${stroke.name}：起点(${start.x},${start.y}) 终点(${end.x},${end.y})`}</title>
      <rect x="0" y="0" width="100" height="100" fill="transparent" onClick={onReplay} style={{ cursor: 'pointer' }} />
    </g>
  );
}
