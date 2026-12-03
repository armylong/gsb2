import { blockedRanges, relationOf, RELATION_TEXT } from '../engine'
import type { DrillStore } from '../store'
import type { EventKind, Frame, Side } from '../types'

const W = 900
const H = 240
const PAD_L = 44
const PAD_R = 24
const TRACK_TOP = 70
const TRACK_H = 96
const ZONE_BAND_TOP = TRACK_TOP + 8
const ZONE_BAND_H = TRACK_H - 16

const EVENT_COLOR: Record<EventKind, string> = {
  firstTouch: 'var(--c-touch)',
  jointHold: 'var(--c-joint)',
  fullRelease: 'var(--c-release)',
  drop: 'var(--critical)',
}

const GRIP_LABEL: Record<Frame['grip'], string> = {
  incoming: '交棒人单持',
  joint: '共同持棒',
  outgoing: '接棒人单持',
  loose: '棒离手',
}

export function TrackView({ store }: { store: DrillStore }) {
  const { lane, frameIndex, side, attemptResults } = store
  const frame = lane.frames[frameIndex]!
  const allX = lane.frames.flatMap((f) => [f.batonBack, f.batonFront, f.incomingX, f.outgoingX])
  const minX = Math.min(...allX, lane.zone.start) - 2
  const maxX = Math.max(...allX, lane.zone.end) + 2
  const sx = (x: number) => PAD_L + ((x - minX) / (maxX - minX)) * (W - PAD_L - PAD_R)

  // 当前帧所属尝试的事件，用于在时间轴上标记
  const activeAttempt =
    lane.attempts.find((a) => {
      const [lo, hi] = a.frameRange
      return frameIndex >= lo && frameIndex <= hi
    }) ?? lane.attempts[0]!
  const activeResult = attemptResults.find((r) => r.attempt.id === activeAttempt.id)
  const eventFrames = new Map<number, { kind: EventKind; pinned?: boolean }[]>()
  activeResult?.events.forEach((e) => {
    for (let i = e.earliest; i <= e.latest; i++) {
      const arr = eventFrames.get(i) ?? []
      arr.push({ kind: e.kind, pinned: e.pinnedFrame === i })
      eventFrames.set(i, arr)
    }
  })

  const showSide: Side | null = side === 'both' ? null : side
  const blockedInner = showSide === 'inner' && !frame.visibility.inner
  const blockedOuter = showSide === 'outer' && !frame.visibility.outer
  const hidden = blockedInner || blockedOuter

  const relation = relationOf(frame, lane.zone.start, lane.zone.end, store.rules.strictLine)
  const relBad = relation === 'after' || relation === 'straddling-exit'

  // 运动员绘制参数
  const inX = sx(frame.incomingX)
  const outX = sx(frame.outgoingX)
  const batonX1 = sx(frame.batonBack)
  const batonX2 = sx(frame.batonFront)
  const runnerY = TRACK_TOP + TRACK_H / 2

  return (
    <div className="track-wrap">
      <svg className="track-svg" viewBox={`0 0 ${W} ${H}`} role="img" aria-label="跑道交接示意">
        {/* 跑道底 */}
        <rect
          x={PAD_L}
          y={TRACK_TOP}
          width={W - PAD_L - PAD_R}
          height={TRACK_H}
          rx={6}
          fill="var(--surface-2)"
          stroke="var(--gridline)"
        />
        {/* 跑道分道线（装饰） */}
        {[0.25, 0.5, 0.75].map((p) => (
          <line
            key={p}
            x1={PAD_L}
            x2={W - PAD_R}
            y1={TRACK_TOP + TRACK_H * p}
            y2={TRACK_TOP + TRACK_H * p}
            stroke="var(--gridline)"
            strokeWidth={1}
          />
        ))}

        {/* 交接区（防护：编辑事实时出口若被改到入口前，按零宽度处理而不画反向矩形） */}
        {lane.zone.end > lane.zone.start && (
          <rect
            x={sx(lane.zone.start)}
            y={ZONE_BAND_TOP}
            width={sx(lane.zone.end) - sx(lane.zone.start)}
            height={ZONE_BAND_H}
            fill="var(--zone-fill)"
          />
        )}
        {/* 入口 / 出口线 */}
        {[
          { x: lane.zone.start, label: '入口线' },
          { x: lane.zone.end, label: '出口线' },
        ].map((ln) => (
          <g key={ln.label}>
            <line
              x1={sx(ln.x)}
              x2={sx(ln.x)}
              y1={TRACK_TOP - 8}
              y2={TRACK_TOP + TRACK_H + 8}
              stroke="var(--zone-line)"
              strokeWidth={2}
            />
            <text
              x={sx(ln.x)}
              y={TRACK_TOP - 14}
              textAnchor="middle"
              fontSize={11}
              fill="var(--text-secondary)"
            >
              {ln.label} {ln.x}m
            </text>
          </g>
        ))}
        <text
          x={(sx(lane.zone.start) + sx(lane.zone.end)) / 2}
          y={TRACK_TOP + TRACK_H + 24}
          textAnchor="middle"
          fontSize={11}
          fill="var(--text-muted)"
        >
          {lane.zone.label}（{lane.zone.start}–{lane.zone.end}m）
        </text>

        {/* 米制刻度 */}
        {Array.from({ length: Math.ceil(maxX) - Math.floor(minX) + 1 }, (_, i) => Math.floor(minX) + i)
          .filter((m) => m % 2 === 0)
          .map((m) => (
            <g key={m}>
              <line
                x1={sx(m)}
                x2={sx(m)}
                y1={TRACK_TOP + TRACK_H + 6}
                y2={TRACK_TOP + TRACK_H + 11}
                stroke="var(--baseline)"
              />
              <text x={sx(m)} y={H - 8} textAnchor="middle" fontSize={10} fill="var(--text-muted)">
                {m}
              </text>
            </g>
          ))}

        {/* 遮挡带（按观察侧） */}
        {showSide &&
          blockedRanges(lane, showSide).map(([a, b]) => {
            const seg = lane.frames.slice(a, b + 1)
            const loX = Math.min(...seg.flatMap((f) => [f.batonBack, f.incomingX, f.outgoingX])) - 1.2
            const hiX = Math.max(...seg.flatMap((f) => [f.batonFront, f.incomingX, f.outgoingX])) + 1.2
            const x1 = sx(loX)
            const x2 = sx(hiX)
            const cx = (x1 + x2) / 2
            return (
              <g key={`${a}-${b}`}>
                <rect
                  x={x1}
                  y={TRACK_TOP - 4}
                  width={Math.max(8, x2 - x1)}
                  height={TRACK_H + 8}
                  fill="var(--blocked)"
                />
                <rect
                  x={cx - 58}
                  y={TRACK_TOP + 4}
                  width={116}
                  height={17}
                  rx={4}
                  fill="var(--surface-1)"
                  opacity={0.92}
                />
                <text
                  x={cx}
                  y={TRACK_TOP + 16}
                  textAnchor="middle"
                  fontSize={10}
                  fill="var(--text-muted)"
                >
                  第{a + 1}–{b + 1}帧遮挡区
                </text>
              </g>
            )
          })}

        {/* 棒（黄色，带深色描边与文字，保证不靠颜色单独识别） */}
        {!hidden && (
          <g>
            {frame.grip === 'loose' ? (
              /* 掉棒：棒落在跑道下方地面上，与持棒位置明确区分 */
              <g>
                <rect
                  x={Math.min(batonX1, batonX2)}
                  y={runnerY + 22}
                  width={Math.abs(batonX2 - batonX1)}
                  height={8}
                  rx={4}
                  fill="var(--c-baton)"
                  stroke="var(--critical)"
                  strokeWidth={1.5}
                  transform={`rotate(-8 ${(batonX1 + batonX2) / 2} ${runnerY + 26})`}
                />
                <text
                  x={(batonX1 + batonX2) / 2}
                  y={runnerY + 30}
                  textAnchor="middle"
                  fontSize={8}
                  fontWeight={700}
                  fill="#0b0b0b"
                >
                  棒
                </text>
              </g>
            ) : (
              <rect
                x={Math.min(batonX1, batonX2)}
                y={runnerY - 5}
                width={Math.abs(batonX2 - batonX1)}
                height={10}
                rx={5}
                fill="var(--c-baton)"
                stroke="var(--text-primary)"
                strokeWidth={1.5}
              />
            )}
            {frame.grip !== 'loose' && (
              <text
                x={(batonX1 + batonX2) / 2}
                y={runnerY + 3.5}
                textAnchor="middle"
                fontSize={9}
                fontWeight={700}
                fill="#0b0b0b"
              >
                棒
              </text>
            )}
          </g>
        )}

        {/* 两名运动员：形状 + 文字标签双重编码；重叠时标签上下错开 */}
        {!hidden &&
          (() => {
            const overlap = Math.abs(inX - outX) < 40
            return (
              <g>
                <Runner x={inX} y={runnerY} color="var(--c-incoming)" label="交" name="交棒人" dy={overlap ? -16 : 0} />
                <Runner x={outX} y={runnerY} color="var(--c-outgoing)" label="接" name="接棒人" dy={overlap ? 18 : 0} />
              </g>
            )
          })()}

        {/* 掉棒标记 */}
        {frame.dropped && !hidden && (
          <text
            x={sx(frame.batonFront)}
            y={runnerY + 48}
            textAnchor="middle"
            fontSize={12}
            fontWeight={700}
            fill="var(--critical)"
          >
            ⚠ 棒落地
          </text>
        )}

        {/* 帧事件小旗标 */}
        {(eventFrames.get(frame.index) ?? []).map(({ kind, pinned }) => (
          <g key={kind}>
            <line
              x1={sx(frame.batonFront)}
              x2={sx(frame.batonFront)}
              y1={TRACK_TOP - 4}
              y2={TRACK_TOP + TRACK_H + 4}
              stroke={EVENT_COLOR[kind]}
              strokeWidth={1.5}
              strokeDasharray="4 3"
            />
            <circle
              cx={sx(frame.batonFront)}
              cy={TRACK_TOP - 4}
              r={pinned ? 6 : 4.5}
              fill={EVENT_COLOR[kind]}
              stroke="var(--surface-1)"
              strokeWidth={2}
            />
          </g>
        ))}

        {/* 遮挡提示 */}
        {hidden && (
          <text
            x={W / 2}
            y={runnerY + 4}
            textAnchor="middle"
            fontSize={13}
            fill="var(--text-secondary)"
          >
            本帧{showSide === 'inner' ? '内侧' : '外侧'}视线被挡 —— 只给本侧能看到的画面，棒与手不做臆测
          </text>
        )}
      </svg>

      {/* 当前帧关系条（文字为主，颜色仅辅助） */}
      <div className="note-banner">
        <strong>第 {frame.index + 1} 帧（t = {frame.t.toFixed(1)}s）</strong>
        ：持棒状态「{GRIP_LABEL[frame.grip]}」；棒（{frame.batonBack.toFixed(2)}–
        {frame.batonFront.toFixed(2)}m）相对边线 ——
        <span className={`relation-chip ${relBad ? 'bad' : ''}`}>{RELATION_TEXT[relation]}</span>
        {frame.note ? `；${frame.note}` : ''}
      </div>
    </div>
  )
}

function Runner({
  x,
  y,
  color,
  label,
  name,
  dy = 0,
}: {
  x: number
  y: number
  color: string
  label: string
  name: string
  dy?: number
}) {
  return (
    <g>
      <circle cx={x} cy={y - 18} r={8} fill={color} stroke="var(--surface-1)" strokeWidth={2} />
      <text x={x} y={y - 14.5} textAnchor="middle" fontSize={9} fontWeight={700} fill="#fff">
        {label}
      </text>
      <rect x={x - 6} y={y - 9} width={12} height={20} rx={4} fill={color} opacity={0.92} />
      <text x={x} y={y + 34 + dy} textAnchor="middle" fontSize={10.5} fill="var(--text-secondary)">
        {name}
      </text>
    </g>
  )
}
