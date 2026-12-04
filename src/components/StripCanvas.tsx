import { useMemo, useRef, useState } from 'react';
import {
  findSnap,
  fmt,
  Gap,
  Placement,
  SegmentType,
  SnapCandidate,
  Strip,
} from '../lib/geometry';

const H = 84; // SVG 高度
const PAD_X = 36;
const BAR_Y = 26;
const BAR_H = 34;

interface Props {
  strip: Strip;
  placements: Placement[];
  gaps: Gap[];
  types: SegmentType[];
  kerf: number;
  selectedTypeId: string | null;
  typeColor: (id: string) => string;
  typeName: (id: string) => string;
  highlightDemo: boolean;
  highlightCutPos: number | null;
  onPlace: (c: SnapCandidate) => void;
  onRemove: (id: string) => void;
  onTogglePin: (id: string) => void;
}

interface HoverInfo {
  gap: Gap;
  cursor: number;
  clientX: number;
  clientY: number;
}

export function StripCanvas(props: Props) {
  const { strip, placements, gaps, types, kerf, selectedTypeId } = props;
  const svgRef = useRef<SVGSVGElement | null>(null);
  const [hover, setHover] = useState<HoverInfo | null>(null);

  const maxLen = strip.length;
  const width = Math.max(520, PAD_X * 2 + maxLen * 6);
  const xOf = (pos: number) => PAD_X + (pos / maxLen) * (width - PAD_X * 2);
  const scale = (width - PAD_X * 2) / maxLen;

  const selectedType = types.find((t) => t.id === selectedTypeId) ?? null;

  const snap = useMemo(() => {
    if (!hover || !selectedType || selectedType.length <= 0) return null;
    const found = findSnap(hover.gap, selectedType.length, kerf, hover.cursor);
    if (!found) return null;
    return {
      ...found,
      candidate: {
        stripId: strip.id,
        typeId: selectedType.id,
        start: found.snap.start,
        end: found.snap.end,
        length: selectedType.length,
        side: found.side,
        cuts: found.snap.cuts,
      } satisfies SnapCandidate,
    };
  }, [hover, selectedType, kerf, strip.id]);

  const toPos = (clientX: number) => {
    const svg = svgRef.current;
    if (!svg) return 0;
    const rect = svg.getBoundingClientRect();
    const x = ((clientX - rect.left) / rect.width) * width;
    return Math.max(0, Math.min(maxLen, (x - PAD_X) / scale));
  };

  const mine = placements
    .filter((p) => p.stripId === strip.id)
    .sort((a, b) => a.start - b.start);

  return (
    <div className="strip-svg-wrap">
      <svg
        ref={svgRef}
        className="strip-svg"
        width={width}
        height={H}
        viewBox={`0 0 ${width} ${H}`}
        role="img"
        aria-label={`${strip.name} 排料图`}
      >
        {/* 条子本体 */}
        <rect
          x={PAD_X}
          y={BAR_Y}
          width={width - PAD_X * 2}
          height={BAR_H}
          fill="#efe9dd"
          stroke="#8d857a"
          strokeWidth={1.5}
          rx={3}
        />

        {/* 不可用区间 */}
        {strip.blocked.map((z) => (
          <g key={z.id}>
            <rect
              x={xOf(z.start)}
              y={BAR_Y - 4}
              width={(z.end - z.start) * scale}
              height={BAR_H + 8}
              fill="#57504a"
              opacity={0.85}
              rx={2}
            />
            <text
              x={xOf((z.start + z.end) / 2)}
              y={BAR_Y + BAR_H / 2 + 4}
              textAnchor="middle"
              fontSize={11}
              fill="#f4f1ea"
            >
              不可用
            </text>
          </g>
        ))}

        {/* 刻度 */}
        {ticks(maxLen).map((t) => (
          <g key={t}>
            <line x1={xOf(t)} y1={BAR_Y + BAR_H} x2={xOf(t)} y2={BAR_Y + BAR_H + 5} stroke="#8d857a" />
            <text x={xOf(t)} y={BAR_Y + BAR_H + 17} textAnchor="middle" fontSize={10} fill="#7a7268">
              {fmt(t)}
            </text>
          </g>
        ))}

        {/* 可交互空档 */}
        {gaps
          .filter((g) => g.stripId === strip.id)
          .map((g, i) => {
            const active = hover?.gap === g;
            return (
              <rect
                key={`${g.start}-${g.end}-${i}`}
                x={xOf(g.start)}
                y={BAR_Y}
                width={(g.end - g.start) * scale}
                height={BAR_H}
                fill={active ? 'rgba(180,83,42,0.16)' : 'transparent'}
                stroke={active ? 'var(--accent)' : 'transparent'}
                strokeDasharray="4 3"
                style={{ cursor: selectedType ? 'copy' : 'default' }}
                onMouseMove={(e) =>
                  setHover({ gap: g, cursor: toPos(e.clientX), clientX: e.clientX, clientY: e.clientY })
                }
                onMouseLeave={() => setHover(null)}
                onClick={(e) => {
                  if (snap && hover?.gap === g) {
                    props.onPlace(snap.candidate);
                    setHover(null);
                  } else if (selectedType) {
                    const found = findSnap(g, selectedType.length, kerf, toPos(e.clientX));
                    if (found) {
                      props.onPlace({
                        stripId: strip.id,
                        typeId: selectedType.id,
                        start: found.snap.start,
                        end: found.snap.end,
                        length: selectedType.length,
                        side: found.side,
                        cuts: found.snap.cuts,
                      });
                      setHover(null);
                    }
                  }
                }}
              >
                {active && selectedType && (
                  <title>
                    空档 {fmt(g.start)}~{fmt(g.end)}，点击摆放「{selectedType.name}」
                  </title>
                )}
              </rect>
            );
          })}

        {/* 吸附预览 */}
        {snap && (
          <g pointerEvents="none">
            <rect
              x={xOf(snap.snap.start)}
              y={BAR_Y + 3}
              width={(snap.snap.end - snap.snap.start) * scale}
              height={BAR_H - 6}
              fill={props.typeColor(selectedType!.id)}
              opacity={0.45}
              stroke={props.typeColor(selectedType!.id)}
              strokeDasharray="5 3"
              rx={3}
            />
            {snap.snap.cuts.map((c, i) => (
              <g key={i}>
                <line
                  x1={xOf(c.pos)}
                  y1={BAR_Y - 6}
                  x2={xOf(c.pos)}
                  y2={BAR_Y + BAR_H + 6}
                  stroke="#b03a2e"
                  strokeWidth={1.6}
                  strokeDasharray="3 2"
                />
                <text x={xOf(c.pos)} y={BAR_Y - 9} textAnchor="middle" className="snap-preview-label">
                  切 {fmt(c.pos)}
                </text>
              </g>
            ))}
          </g>
        )}

        {/* 已摆放段 */}
        {mine.map((p) => {
          const color = props.typeColor(p.typeId);
          return (
            <g key={p.id} className="placement">
              <rect
                x={xOf(p.start)}
                y={BAR_Y + 2}
                width={p.length * scale}
                height={BAR_H - 4}
                fill={color}
                opacity={p.pinned ? 0.95 : 0.82}
                stroke={p.pinned ? '#8a5a17' : '#4a4239'}
                strokeWidth={p.pinned ? 2 : 1}
                rx={3}
              />
              <text
                x={xOf(p.start + p.length / 2)}
                y={BAR_Y + BAR_H / 2 - 1}
                textAnchor="middle"
                fontSize={12}
                fill="#fff"
                fontWeight={600}
              >
                {props.typeName(p.typeId)} {fmt(p.length)}
              </text>
              <text
                x={xOf(p.start + p.length / 2)}
                y={BAR_Y + BAR_H / 2 + 13}
                textAnchor="middle"
                fontSize={10}
                fill="rgba(255,255,255,0.92)"
              >
                {fmt(p.start)}~{fmt(p.start + p.length)}
                {p.pinned ? ' · 钉住' : ''}
              </text>
              {/* 操作按钮 */}
              <g
                style={{ cursor: 'pointer' }}
                onClick={(e) => {
                  e.stopPropagation();
                  props.onTogglePin(p.id);
                }}
              >
                <title>{p.pinned ? '取消钉住' : '钉住此段（试排时保留位置）'}</title>
                <circle cx={xOf(p.start) + 9} cy={BAR_Y + 9} r={7} fill="rgba(255,255,255,0.9)" />
                <text x={xOf(p.start) + 9} y={BAR_Y + 13} textAnchor="middle" fontSize={10}>
                  {p.pinned ? '📍' : '定'}
                </text>
              </g>
              <g
                style={{ cursor: 'pointer' }}
                onClick={(e) => {
                  e.stopPropagation();
                  props.onRemove(p.id);
                }}
              >
                <title>删除此段</title>
                <circle cx={xOf(p.start + p.length) - 9} cy={BAR_Y + 9} r={7} fill="rgba(255,255,255,0.9)" />
                <text x={xOf(p.start + p.length) - 9} y={BAR_Y + 13} textAnchor="middle" fontSize={10}>
                  ✕
                </text>
              </g>
            </g>
          );
        })}

        {/* 切割清单联动高亮 */}
        {props.highlightCutPos !== null && (
          <line
            className="cut-highlight-line"
            x1={xOf(props.highlightCutPos)}
            y1={BAR_Y - 8}
            x2={xOf(props.highlightCutPos)}
            y2={BAR_Y + BAR_H + 8}
            stroke="#b4532a"
            strokeWidth={2.4}
            pointerEvents="none"
          />
        )}

        {/* 端点标签 */}
        <text x={PAD_X} y={BAR_Y - 9} textAnchor="middle" fontSize={10.5} fill="#3f7d52" fontWeight={600}>
          端点 0（免切）
        </text>
        <text
          x={xOf(maxLen)}
          y={BAR_Y - 9}
          textAnchor="middle"
          fontSize={10.5}
          fill="#3f7d52"
          fontWeight={600}
        >
          端点 {fmt(maxLen)}（免切）
        </text>
      </svg>

      {hover && snap && (
        <div
          className="tooltip-box"
          style={{ left: Math.min(hover.clientX + 14, window.innerWidth - 300), top: hover.clientY + 14 }}
        >
          <div>
            贴<b>{snap.side === 'left' ? '左' : '右'}</b>摆入「{selectedType?.name}」，净长{' '}
            <b>{fmt(snap.candidate.length)}</b>
          </div>
          <div>
            净段区间：<b>{fmt(snap.snap.start)} ~ {fmt(snap.snap.end)}</b>
          </div>
          {snap.snap.cuts.length === 0 ? (
            <div>两端都是现成边界，无需切口</div>
          ) : (
            snap.snap.cuts.map((c, i) => (
              <div key={i}>
                {c.kind === 'shared' ? '共享切口' : '缺口分离刀'}：从 <b>{fmt(c.pos)}</b> 下刀
                {kerf > 0 ? `（刀口占 ${fmt(kerf)}）` : '（零切口，一条线）'}
              </div>
            ))
          )}
        </div>
      )}
      {hover && selectedType && !snap && (
        <div
          className="tooltip-box"
          style={{ left: Math.min(hover.clientX + 14, window.innerWidth - 300), top: hover.clientY + 14 }}
        >
          此空档放不下「{selectedType.name}」（需净长 {fmt(selectedType.length)}
          {kerf > 0 ? `，另需切口 ${fmt(kerf)}` : ''}）
        </div>
      )}
    </div>
  );
}

function ticks(max: number): number[] {
  const raw = max / 10;
  const step = raw <= 12 ? 10 : raw <= 24 ? 20 : 50;
  const out: number[] = [];
  for (let t = 0; t <= max + 1e-9; t += step) out.push(Number(t.toFixed(4)));
  return out;
}
