import { NODES } from '../model/data'
import { formatFlow } from '../model/solver'
import { ROOM_STATUS_LABEL } from '../model/compare'
import type { RoomStatus, Solution } from '../model/types'

interface Props {
  selected: string | null
  solution: Solution
  onClose: () => void
}

const STATUS_CLASS: Record<RoomStatus, string> = {
  flowing: 'st-flowing',
  quiet: 'st-quiet',
  cancelled: 'st-cancelled',
  isolated: 'st-isolated',
  disconnected: 'st-disconnected',
  noExterior: 'st-noexterior',
}

export function RoomDetail({ selected, solution, onClose }: Props) {
  const node = selected ? NODES[selected] : null
  if (!node) return null
  const room = solution.rooms[selected!]
  if (!room) return null

  return (
    <div className="panel room-panel">
      <div className="panel-head">
        <div>
          <h2>{node.name}</h2>
          <span className="panel-sub">
            室内压力 {room.pressure.toFixed(1)} Pa · 简化口径净交换 {formatFlow(room.externalNet)}
          </span>
        </div>
        <button type="button" className="close-btn" onClick={onClose} aria-label="关闭房间明细">
          ×
        </button>
      </div>

      <div className={`status-banner ${STATUS_CLASS[room.status]}`}>
        <strong>{ROOM_STATUS_LABEL[room.status]}</strong>
        <span>{room.note}</span>
      </div>

      <div className="balance-grid">
        <div className="balance-cell">
          <span className="balance-label">送入</span>
          <span className="balance-value">{formatFlow(room.totalIn)}</span>
        </div>
        <div className="balance-cell">
          <span className="balance-label">排出</span>
          <span className="balance-value">{formatFlow(room.totalOut)}</span>
        </div>
        <div className="balance-cell">
          <span className="balance-label">残差</span>
          <span className={`balance-value ${Math.abs(room.residual) < 0.01 ? 'ok' : 'bad'}`}>
            {formatFlow(Math.abs(room.residual))}
          </span>
        </div>
      </div>
      <div className="balance-verdict">
        {Math.abs(room.residual) < 0.01 ? '✓ 进出总量对得上' : '✗ 进出总量不一致'}
        <span className="verdict-caveat">
          （简化口径下由「每间房送入 = 排出」直接解出，数值上恒成立；它只说明账目平，不代表真实换气量。）
        </span>
      </div>

      {room.status === 'quiet' || room.status === 'isolated' || room.status === 'disconnected' || room.status === 'noExterior' ? (
        <div className="quiet-box">
          <span className="quiet-glyph">≈</span>
          <div>
            <strong>安静状态</strong>
            <p>
              没有可确认的朝向。画面不画箭头，只保留连线与两侧压力；
              {room.status === 'isolated'
                ? '所有出入口都已关闭。'
                : room.status === 'disconnected'
                  ? '这一组房间与外侧断开，组内流向不可确认。'
                  : room.status === 'noExterior'
                    ? '本间不直接接外，也没有可确认的净流。'
                    : '两侧压力相当。'}
            </p>
          </div>
        </div>
      ) : null}

      <div className="flow-columns">
        <div className="flow-col">
          <div className="flow-col-title in">
            <span>送进来</span>
            <span className="flow-total">{formatFlow(room.totalIn)}</span>
          </div>
          {room.inflow.length === 0 ? (
            <div className="flow-empty">无送入</div>
          ) : (
            room.inflow.map((v) => (
              <div className="flow-line" key={`in-${v.edgeId}`}>
                <span className="flow-q">{formatFlow(v.q)}</span>
                <span className="flow-from">{v.otherName}</span>
                <span className="flow-via" title={v.name}>
                  {v.edgeId}
                </span>
              </div>
            ))
          )}
        </div>
        <div className="flow-col">
          <div className="flow-col-title out">
            <span>排走</span>
            <span className="flow-total">{formatFlow(room.totalOut)}</span>
          </div>
          {room.outflow.length === 0 ? (
            <div className="flow-empty">无排出</div>
          ) : (
            room.outflow.map((v) => (
              <div className="flow-line" key={`out-${v.edgeId}`}>
                <span className="flow-q">{formatFlow(v.q)}</span>
                <span className="flow-from">{v.otherName}</span>
                <span className="flow-via" title={v.name}>
                  {v.edgeId}
                </span>
              </div>
            ))
          )}
        </div>
      </div>

      {room.status === 'cancelled' ? (
        <div className="cancel-note">
          送入 {formatFlow(room.totalIn)} 与排出 {formatFlow(room.totalOut)} 方向相反、数值相等，
          对外净交换 {formatFlow(room.externalNet)}。这表示「进出抵消」，不是安静。
        </div>
      ) : null}
    </div>
  )
}
