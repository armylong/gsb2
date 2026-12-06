import { EXTERIOR_IDS, NODES, OPENINGS } from '../model/data'
import { formatFlow } from '../model/solver'
import type { Config, Solution } from '../model/types'

interface Props {
  working: Config
  solution: Solution
  selected: string | null
  onOutsideChange: (id: 'OW' | 'OE' | 'OS', value: number) => void
  onToggleOpen: (id: string) => void
  onSizeChange: (id: string, value: number) => void
  onToggleFan: (id: string) => void
  onReverseFan: (id: string) => void
  onSelect: (id: string | null) => void
}

export function Controls({
  working,
  solution,
  selected,
  onOutsideChange,
  onToggleOpen,
  onSizeChange,
  onToggleFan,
  onReverseFan,
  onSelect,
}: Props) {
  return (
    <div className="panel controls-panel">
      <div className="panel-head">
        <h2>布置操作</h2>
        <span className="panel-sub">改压力、开关门窗、调开度、转风机</span>
      </div>

      <div className="field-group">
        <div className="field-group-title">
          外侧压力 <span className="unit">Pa · 简化为静压</span>
        </div>
        {EXTERIOR_IDS.map((id) => {
          const node = NODES[id]
          return (
            <div className="outside-row" key={id}>
              <label className="outside-label" htmlFor={`out-${id}`}>
                <span className="dot" style={{ background: node.tone }} />
                {node.name}
              </label>
              <input
                id={`out-${id}`}
                type="range"
                min={-30}
                max={30}
                step={1}
                value={working.outside[id]}
                onChange={(e) => onOutsideChange(id, Number(e.target.value))}
                className="slider"
              />
              <span className="outside-value">
                {working.outside[id] > 0 ? '+' : ''}
                {working.outside[id]}
              </span>
            </div>
          )
        })}
        <div className="field-note">同一压力下不产生气流；差值才驱动流向。</div>
      </div>

      <div className="field-group">
        <div className="field-group-title">门窗与风机</div>
         <div className="opening-list">
          {OPENINGS.map((def) => {
            const state = working.openings[def.id]
            const edge = solution.edges[def.id]
            const isSelected = selected === def.id
            return (
              <div
                className={`opening-row${isSelected ? ' is-selected' : ''}${state.open ? '' : ' is-closed'}`}
                key={def.id}
              >
                <button
                  type="button"
                  className="opening-name"
                  onClick={() => onSelect(isSelected ? null : def.id)}
                  aria-pressed={isSelected}
                >
                  <span className={`kind-tag ${def.kind}`}>{def.kind === 'window' ? '窗' : '门'}</span>
                  <span className="opening-name-text">{def.short}</span>
                  <span className="opening-flow">{edge.status === 'unknown' ? '—' : formatFlow(edge.q)}</span>
                </button>

                <div className="opening-cells">
                  <button
                    type="button"
                    className={`toggle ${state.open ? 'on' : 'off'}`}
                    onClick={() => onToggleOpen(def.id)}
                    aria-label={`${state.open ? '关闭' : '打开'}${def.name}`}
                  >
                    {state.open ? '开' : '关'}
                  </button>

                  <div className="size-cell">
                    <input
                      type="range"
                      min={0}
                      max={100}
                      step={5}
                      value={state.size}
                      disabled={!state.open}
                      onChange={(e) => onSizeChange(def.id, Number(e.target.value))}
                      aria-label={`${def.name}开度`}
                      className="slider small"
                    />
                    <span className="size-text">{state.size}%</span>
                  </div>

                  {def.hasFan ? (
                    <div className="fan-cell">
                      <button
                        type="button"
                        className={`toggle fan ${state.fanOn && state.open ? 'on' : 'off'}`}
                        onClick={() => onToggleFan(def.id)}
                        aria-label={`${def.name}风机${state.fanOn ? '停机' : '启动'}`}
                        disabled={!state.open}
                      >
                        风机
                      </button>
                      <button
                        type="button"
                        className="reverse"
                        onClick={() => onReverseFan(def.id)}
                        disabled={!state.open || !state.fanOn}
                        aria-label={`反转${def.name}风机`}
                        title="反转风机方向"
                      >
                        {state.fanDir === 1 ? '送→' : '排←'}
                      </button>
                    </div>
                  ) : (
                    <span className="fan-cell door-note">无风机</span>
                  )}
                </div>
              </div>
            )
          })}
        </div>
        <div className="field-note">
          「送」为向室内吹，「排」为向室外排。开度按简化口径线性缩放通流能力。
        </div>
      </div>
    </div>
  )
}
