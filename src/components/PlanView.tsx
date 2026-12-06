import { useState } from 'react'
import { NODES, OPENINGS } from '../model/data'
import { formatFlow } from '../model/solver'
import type { Comparison, FlowEdgeStatus, NodeId, Solution } from '../model/types'

interface Props {
  solution: Solution
  comparison: Comparison
  selected: string | null
  onSelect: (id: string | null) => void
  onToggleOpening: (id: string) => void
  onToggleFan: (id: string) => void
  showBaselineGhost: boolean
}

const FLOW_RAMP = ['#a9c9f2', '#6da7ec', '#2a78d6', '#256abf', '#184f95']
const STATUS_LABEL: Record<FlowEdgeStatus, string> = {
  flowing: '有流向',
  quiet: '安静 · 无净流',
  closed: '关闭',
  unknown: '不可确认',
}

function rampColor(q: number, maxFlow: number): string {
  const ratio = Math.min(1, Math.abs(q) / Math.max(maxFlow, 0.001))
  const idx = Math.min(FLOW_RAMP.length - 1, Math.floor(ratio * FLOW_RAMP.length))
  return FLOW_RAMP[idx]
}


function arrowHead(x: number, y: number, angDeg: number, size: number, color: string) {
  const a = (angDeg * Math.PI) / 180
  const tip = [x + Math.cos(a) * size, y + Math.sin(a) * size]
  const left = [x + Math.cos(a + 2.5) * size * 0.66, y + Math.sin(a + 2.5) * size * 0.66]
  const right = [x + Math.cos(a - 2.5) * size * 0.66, y + Math.sin(a - 2.5) * size * 0.66]
  return (
    <path
      d={`M ${tip[0]} ${tip[1]} L ${left[0]} ${left[1]} L ${right[0]} ${right[1]} Z`}
      fill={color}
    />
  )
}

export function PlanView({
  solution,
  comparison,
  selected,
  onSelect,
  onToggleOpening,
  onToggleFan,
  showBaselineGhost,
}: Props) {
  const [hover, setHover] = useState<{ x: number; y: number; title: string; lines: string[] } | null>(null)
  const affected = new Set(comparison.affected.filter((a) => a.reach).map((a) => a.nodeId))

  return (
    <div className="plan-wrap">
      <svg
        className="plan"
        viewBox="0 110 1000 730"
        role="img"
        aria-label="教室、走廊与室外节点示意：门窗、风机为可启闭连线，箭头表示流向与相对流量"
        onPointerLeave={() => setHover(null)}
      >
        <defs>
          <pattern id="hatch" width="9" height="9" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
            <rect width="9" height="9" fill="#f4f1ea" />
            <line x1="0" y1="0" x2="0" y2="9" stroke="#d5d0c3" strokeWidth="2.5" />
          </pattern>
          <pattern id="noflow" width="8" height="8" patternUnits="userSpaceOnUse">
            <rect width="8" height="8" fill="#fbfaf6" />
            <circle cx="4" cy="4" r="1.3" fill="#cfc9bc" />
          </pattern>
          <filter id="roomShadow" x="-3%" y="-3%" width="106%" height="106%">
            <feDropShadow dx="0" dy="2" stdDeviation="3" floodColor="#2f2d29" floodOpacity="0.10" />
          </filter>
        </defs>

        {/* 室外区块背景 */}
        <rect x="0" y="110" width="1000" height="730" fill="#f3f1eb" />
        <rect x="6" y="200" width="70" height="300" rx="35" fill="#e9e5da" opacity="0.7" />
        <rect x="924" y="200" width="70" height="300" rx="35" fill="#e9e5da" opacity="0.7" />
        <rect x="446" y="652" width="108" height="96" rx="28" fill="#e9e5da" opacity="0.7" />

        {/* 房间 */}
        {Object.values(NODES)
          .filter((n) => n.rect)
          .map((n) => {
            const r = n.rect!
            const selectedHere = selected === n.id
            const isAffected = affected.has(n.id)
            const status = solution.rooms[n.id]?.status ?? 'quiet'
            return (
              <g key={n.id}>
                <rect
                  x={r.x}
                  y={r.y}
                  width={r.w}
                  height={r.h}
                  rx={14}
                  fill={n.kind === 'corridor' ? '#f8f7f3' : '#ffffff'}
                  stroke={selectedHere ? '#1f1e1b' : isAffected ? '#eb6834' : '#b7b2a6'}
                  strokeWidth={selectedHere ? 2.6 : isAffected ? 2 : 1.4}
                  filter="url(#roomShadow)"
                />
                {status === 'isolated' || status === 'disconnected' ? (
                  <rect x={r.x} y={r.y} width={r.w} height={r.h} rx={14} fill="url(#hatch)" opacity="0.85" />
                ) : null}
                {status === 'noExterior' ? (
                  <rect x={r.x} y={r.y} width={r.w} height={r.h} rx={14} fill="url(#noflow)" opacity={0.5} />
                ) : null}
                {status === 'quiet' ? (
                  <text
                    x={r.x + r.w / 2}
                    y={r.y + r.h / 2 + 8}
                    textAnchor="middle"
                    className="quiet-watermark"
                  >
                    ≈
                  </text>
                ) : null}
                {selectedHere ? (
                  <rect
                    x={r.x - 5}
                    y={r.y - 5}
                    width={r.w + 10}
                    height={r.h + 10}
                    rx={18}
                    fill="none"
                    stroke="#1f1e1b"
                    strokeOpacity={0.18}
                    strokeWidth={2}
                  />
                ) : null}
                <g
                  className="room-hit"
                  tabIndex={0}
                  role="button"
                  aria-label={`查看${n.name}的进出明细`}
                  onClick={() => onSelect(selected === n.id ? null : (n.id as NodeId))}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault()
                      onSelect(selected === n.id ? null : (n.id as NodeId))
                    }
                  }}
                >
                  <rect x={r.x} y={r.y} width={r.w} height={r.h} rx={14} fill="transparent" />
                </g>
                <text x={r.x + 14} y={r.y + 26} className="room-name">
                  {n.name}
                </text>
                {n.kind !== 'corridor' ? (
                  <g>
                    <rect
                      x={r.x + 12}
                      y={r.y + 35}
                      width={chipWidth(statusChip(solution.rooms[n.id]?.status ?? 'quiet'))}
                      height={17}
                      rx={8.5}
                      fill="#f2efe7"
                      stroke="#ded9cd"
                      strokeWidth={0.8}
                    />
                    <text
                      x={r.x + 12 + chipWidth(statusChip(solution.rooms[n.id]?.status ?? 'quiet')) / 2}
                      y={r.y + 47.5}
                      textAnchor="middle"
                      className="room-chip"
                    >
                      {statusChip(solution.rooms[n.id]?.status ?? 'quiet')}
                    </text>
                  </g>
                ) : null}
                {n.kind !== 'corridor' ? (
                  <text x={r.x + 12} y={r.y + r.h - 12} className="room-sub">
                    送 {formatFlow(solution.rooms[n.id]?.totalIn ?? 0)} · 排 {formatFlow(solution.rooms[n.id]?.totalOut ?? 0)}
                  </text>
                ) : null}
                {isAffected ? (
                  <g>
                    <circle cx={r.x + r.w - 22} cy={r.y + 20} r={10} fill="#eb6834" />
                    <text x={r.x + r.w - 22} y={r.y + 24} textAnchor="middle" className="badge-mark">
                      变
                    </text>
                  </g>
                ) : null}
              </g>
            )
          })}

        {/* 室外节点 */}
        {Object.values(NODES)
          .filter((n) => n.kind === 'outside')
          .map((n) => {
            const selectedHere = selected === n.id
            const isAffected = affected.has(n.id)
            const pressure = solution.pressures[n.id as string]
            return (
              <g
                key={n.id}
                className="outside-node"
                onClick={() => onSelect(selected === n.id ? null : (n.id as NodeId))}
              >
                <circle
                  cx={n.cx}
                  cy={n.cy}
                  r={n.r}
                  fill={selectedHere ? '#ffffff' : isAffected ? '#fdf1ec' : '#ffffff'}
                  stroke={selectedHere ? '#1f1e1b' : isAffected ? '#eb6834' : '#b7b2a6'}
                  strokeWidth={selectedHere ? 2.6 : isAffected ? 2 : 1.4}
                />
                <circle cx={n.cx! - 12} cy={n.cy! - 14} r={3} fill={n.tone} opacity={0.8} />
                <text x={n.cx} y={n.cy! - 2} textAnchor="middle" className="outside-name">
                  {n.short}
                </text>
                <text x={n.cx} y={n.cy! + 14} textAnchor="middle" className="outside-p">
                  {pressure.toFixed(0)} Pa
                </text>
                <text x={n.cx} y={n.cy! + n.r! + 17} textAnchor="middle" className="outside-caption">
                  外侧压力
                </text>
              </g>
            )
          })}

        {/* 基线示意（虚线） */}
        {showBaselineGhost && comparison.hasBaseline
          ? comparison.edgeChanges.map((change) => {
              const def = OPENINGS.find((o) => o.id === change.edgeId)
              if (!def) return null
              const a = def.pts[0]
              const b = def.pts[def.pts.length - 1]
              return (
                <line
                  key={`ghost-${change.edgeId}`}
                  x1={a[0]}
                  y1={a[1]}
                  x2={b[0]}
                  y2={b[1]}
                  stroke="#8f8a7e"
                  strokeWidth={2}
                  strokeDasharray="3 5"
                  opacity={0.55}
                />
              )
            })
          : null}

        {/* 连线（门窗） */}
        {OPENINGS.map((def) => {
          const edge = solution.edges[def.id]
          const a = def.pts[0]
          const b = def.pts[1] ?? def.pts[def.pts.length - 1]
          const ang = (Math.atan2(b[1] - a[1], b[0] - a[0]) * 180) / Math.PI
          const reversed = edge.direction === -1
          const drawnAng = reversed ? ang + 180 : ang
          const selectedInvolved = selected === def.from || selected === def.to
          const dim = selected !== null && !selectedInvolved
          const changed = comparison.changedEdgeIds.includes(def.id)
          const direct = comparison.directEdgeIds.includes(def.id)
          const color = rampColor(edge.q, solution.maxFlow)
          const strokeW = Math.min(8, 1.4 + Math.abs(edge.q) / Math.max(solution.maxFlow, 1) * 5.2)
                  const isClosed = edge.status === 'closed'
          const isUnknown = edge.status === 'unknown'
          const isQuiet = edge.status === 'quiet'
          const flowLabel = isUnknown ? '—' : formatFlow(edge.q)
          const isFanActive = def.hasFan && solution.edges[def.id].fanHead !== 0 && !isClosed

          return (
            <g key={def.id} opacity={dim ? 0.26 : 1}>
              {/* 线 */}
              {isClosed ? (
                <line
                  x1={a[0]}
                  y1={a[1]}
                  x2={b[0]}
                  y2={b[1]}
                  stroke="#c3beb1"
                  strokeWidth={1.4}
                  strokeDasharray="4 4"
                />
              ) : isUnknown ? (
                <line
                  x1={a[0]}
                  y1={a[1]}
                  x2={b[0]}
                  y2={b[1]}
                  stroke="#cfc9bc"
                  strokeWidth={strokeW}
                  strokeDasharray="3 4"
                />
              ) : isQuiet ? (
                <line
                  x1={a[0]}
                  y1={a[1]}
                  x2={b[0]}
                  y2={b[1]}
                  stroke="#cbc6ba"
                  strokeWidth={1.6}
                />
              ) : (
                <line
                  x1={a[0]}
                  y1={a[1]}
                  x2={b[0]}
                  y2={b[1]}
                  stroke={color}
                  strokeWidth={strokeW}
                  strokeLinecap="round"
                />
              )}

              {/* 传播变化标记：橙色外环 */}
              {changed && !direct ? (
                <line
                  x1={a[0]}
                  y1={a[1]}
                  x2={b[0]}
                  y2={b[1]}
                  stroke="#eb6834"
                  strokeWidth={strokeW + 6}
                  opacity={0.18}
                  strokeLinecap="round"
                />
              ) : null}

              {/* 门/窗的启闭标记 */}
              {"gate" in def && def.gate ? (
                <GateMark
                  def={def}
                  status={edge.status}
                  ang={def.id === 'W1' || def.id === 'W2' ? -32 : def.id === 'D1' || def.id === 'D2' ? 0 : 90}
                  onToggle={() => onToggleOpening(def.id)}
                />
              ) : null}

              {/* 风机 */}
              {def.hasFan ? (
                <g
                  transform={`translate(${def.fanAt?.[0] ?? (a[0] + b[0]) / 2}, ${def.fanAt?.[1] ?? (a[1] + b[1]) / 2})`}
                  opacity={isClosed ? 0.32 : 1}
                  className={isClosed ? '' : 'fan-hit'}
                  onClick={(e) => {
                    e.stopPropagation()
                    if (!isClosed) onToggleFan(def.id)
                  }}
                >
                  <title>{def.name} 风机（点击启停）</title>
                  {isFanActive ? (
                    <g>
                      <circle
                        r={11}
                        fill={solution.edges[def.id].fanHead > 0 ? '#eb6834' : '#ffffff'}
                        stroke="#eb6834"
                        strokeWidth={1.6}
                      />
                      <text
                        y={3.6}
                        textAnchor="middle"
                        className={
                          solution.edges[def.id].fanHead > 0 ? 'fan-glyph-on' : 'fan-glyph-pale'
                        }
                      >
                        {solution.edges[def.id].fanHead > 0 ? '送' : '排'}
                      </text>
                    </g>
                  ) : (
                    <g>
                      <circle r={10} fill="#f6f4ee" stroke="#c8c2b4" strokeWidth={1.2} strokeDasharray="3 3" />
                      <text y={3.6} textAnchor="middle" className="fan-glyph-off">
                        扇
                      </text>
                    </g>
                  )}
                </g>
              ) : null}

              {/* 箭头：沿连线找一处避开门窗标记的位置 */}
              {!isClosed && !isUnknown && !isQuiet
                ? (() => {
                    const len = Math.hypot(b[0] - a[0], b[1] - a[1])
                    const gate = def.gate
                    const gateT =
                      len > 1
                        ? ((gate[0] - a[0]) * (b[0] - a[0]) + (gate[1] - a[1]) * (b[1] - a[1])) /
                          (len * len)
                        : 0.5
                    let best = 0.6
                    let bestGap = -1
                    const candidates = len < 110 ? [0.16, 0.84] : [0.32, 0.5, 0.68, 0.82]
                    for (const t of candidates) {
                      const gap = Math.abs(t - gateT) * len
                      if (gap > bestGap && t > 0.2 && t < 0.92) {
                        bestGap = gap
                        best = t
                      }
                    }
                    if (bestGap < 10) {
                      best = 0.5
                    }
                    const px = a[0] + (b[0] - a[0]) * best
                    const py = a[1] + (b[1] - a[1]) * best
                    const size = len < 90 ? 9 : 11
                    return arrowHead(px, py, drawnAng, size, color)
                  })()
                : null}


              {/* 流量标签 */}
              <g
                transform={`translate(${def.labelAt[0]}, ${def.labelAt[1]})`}
                className="edge-label-group"
                onPointerEnter={(e) =>
                  setHover({
                    x: e.clientX,
                    y: e.clientY,
                    title: `${def.name}${edge.status === 'flowing' ? (edge.direction === 1 ? ' · 顺箭头' : ' · 反箭头') : ''}`,
                    lines: [
                      `状态：${STATUS_LABEL[edge.status]}`,
                      `相对流量：${flowLabel}${edge.status === 'flowing' ? '（按全场最大值归一）' : ''}`,
                      `两侧压差：${formatFlow(edge.passiveDrive)}`,
                      `简化通流系数：${edge.conductance.toFixed(2)}`,
                      def.hasFan
                        ? `风头：${edge.fanHead === 0 ? '停机' : `${edge.fanHead > 0 ? '向室内 +' : '向室外 '}${edge.fanHead}`}`
                        : '无风机',
                    ],
                  })
                }
                onPointerLeave={() => setHover(null)}
              >
                {(() => {
                  const label = `${def.short} ${flowLabel}`
                  const w = Math.max(46, label.length * 11 + 14)
                  const left = def.anchor === 'start' ? -2 : def.anchor === 'end' ? -w : -w / 2
                  return (
                    <>
                      <rect
                        x={left}
                        y={-11}
                        width={w}
                        height={16}
                        rx={4}
                        fill="#fbfaf6"
                        stroke={isClosed ? '#ddd8cc' : changed ? '#eb6834' : '#e2ddd2'}
                        strokeWidth={1}
                      />
                      <text
                        x={def.anchor === 'start' ? 6 : def.anchor === 'end' ? -6 : 0}
                        y={1}
                        textAnchor={def.anchor}
                        className={
                          isClosed || isQuiet || isUnknown ? 'flow-label muted' : 'flow-label'
                        }
                      >
                        {label}
                      </text>
                    </>
                  )
                })()}
              </g>
            </g>
          )
        })}

        {/* 图例与说明 */}
        <g transform="translate(24, 794)">
          <rect x={0} y={-16} width={330} height={44} rx={8} fill="#fbfaf6" stroke="#e2ddd2" />
          <line x1={14} y1={-2} x2={44} y2={-2} stroke="#2a78d6" strokeWidth={5} strokeLinecap="round" />
          <text x={52} y={2} className="legend-text">
            线条越粗 · 相对流量越大
          </text>
          <line x1={14} y1={16} x2={44} y2={16} stroke="#cbc6ba" strokeWidth={1.6} />
          <text x={52} y={20} className="legend-text">
            细灰线 / ≈ 安静 · 无可确认净流
          </text>
        </g>
        <g transform="translate(628, 780)">
          <rect x={0} y={-16} width={348} height={44} rx={8} fill="#fbfaf6" stroke="#e2ddd2" />
          <circle cx={20} cy={-2} r={7} fill="#eb6834" opacity={0.18} />
          <line x1={11} y1={-2} x2={29} y2={-2} stroke="#2a78d6" strokeWidth={4} />
          <text x={36} y={2} className="legend-text">
            橙色环：受本次操作波及的连线
          </text>
          <rect x={12} y={10} width={16} height={12} rx={3} fill="url(#hatch)" stroke="#c3beb1" />
          <text x={36} y={20} className="legend-text">
            斜线阴影 / 点阵：无确认流向
          </text>
        </g>
      </svg>

      {hover ? (
        <div className="plan-tooltip" style={{ left: hover.x + 14, top: hover.y + 12 }}>
          <strong>{hover.title}</strong>
          {hover.lines.map((line) => (
            <span key={line}>{line}</span>
          ))}
        </div>
      ) : null}

      <div className="plan-hint">
        点房间框看进出明细；点门/窗圆标开关开口，点风机圆标启停。鼠标悬停连线看压差与风头。
      </div>
    </div>
  )
}

function chipWidth(label: string): number {
  return Math.max(64, label.length * 11 + 18)
}

function statusChip(status: string): string {
  const map: Record<string, string> = {
    flowing: '有明确流向',
    quiet: '安静',
    cancelled: '进出抵消',
    isolated: '出入口封闭',
    disconnected: '与外侧断开',
    noExterior: '无外侧开口',
  }
  return map[status] ?? status
}

function GateMark({
  def,
  status,
  ang,
  onToggle,
}: {
  def: (typeof OPENINGS)[number]
  status: FlowEdgeStatus
  ang: number
  onToggle: () => void
}) {
  const [gx, gy] = def.gate
  const isClosed = status === 'closed'
  const isUnknown = status === 'unknown'
  const isWindow = def.kind === 'window'
  const wallAng = ang + 90
  const w = isWindow ? 20 : 24
  const h = isWindow ? 5 : 8
  return (
    <g transform={`translate(${gx}, ${gy})`} className="gate-mark">
      <g transform={`rotate(${wallAng})`}>
        <rect
          x={-w / 2}
          y={-h / 2}
          width={w}
          height={h}
          rx={2}
          fill={isClosed ? '#d9d4c7' : '#ffffff'}
          stroke={isClosed ? '#b1ab9d' : '#7d796e'}
          strokeWidth={1.2}
        />
        {isWindow && !isClosed ? (
          <line x1={-w / 2 + 3} y1={0} x2={w / 2 - 3} y2={0} stroke="#b1ab9d" strokeWidth={1} />
        ) : null}
      </g>
      {isClosed ? (
        <g transform={`rotate(${ang})`} stroke="#807c72" strokeWidth={2} strokeLinecap="round">
          <line x1={-6} y1={-6} x2={6} y2={6} />
          <line x1={6} y1={-6} x2={-6} y2={6} />
        </g>
      ) : null}
      {isUnknown ? (
        <circle r={15} fill="none" stroke="#cfc9bc" strokeWidth={1.2} strokeDasharray="3 3" />
      ) : null}
      <circle
        r={13}
        cx={0}
        cy={0}
        fill="transparent"
        className="gate-hit"
        aria-label={`${status === 'closed' ? '打开' : '关闭'}${def.name}`}
        onClick={(e) => {
          e.stopPropagation()
          onToggle()
        }}
      />
    </g>
  )
}
