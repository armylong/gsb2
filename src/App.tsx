import { useEffect } from 'react'
import { TrackView } from './components/TrackView'
import { Timeline } from './components/Timeline'
import {
  ClaimsPanel,
  DiffPanel,
  EventsPanel,
  FactEditorPanel,
  ObservationPanel,
  RulesPanel,
} from './components/SidePanels'
import { useDrillStore } from './store'
import type { Side } from './types'

const SIDE_LABEL: Record<Side | 'both', string> = {
  inner: '内侧视角',
  outer: '外侧视角',
  both: '双侧对照',
}

export default function App() {
  const store = useDrillStore()
  const {
    scenarios,
    scenario,
    lane,
    laneId,
    side,
    setSide,
    theme,
    setTheme,
    attemptResults,
    selectScenario,
    selectLane,
  } = store

  useEffect(() => {
    document.documentElement.dataset.theme = theme
  }, [theme])

  return (
    <div className="app" data-theme={theme}>
      <header className="topbar">
        <div>
          <h1>校内接力跑 · 交棒复核演练台</h1>
          <div className="subtitle">虚构画面 · 帧级复盘 · 两侧证据对照（数据均为课堂编造，不代表真实比赛）</div>
        </div>
        <span className="spacer" />
        <button className="tight" onClick={() => setTheme(theme === 'light' ? 'dark' : 'light')}>
          {theme === 'light' ? '🌙 深色' : '☀ 浅色'}
        </button>
      </header>

      {/* 场景切换 */}
      <div className="tabs">
        {scenarios.map((s) => (
          <button
            key={s.id}
            className={`tab ${s.id === scenario.id ? 'active' : ''}`}
            onClick={() => selectScenario(s.id)}
          >
            {s.name}
          </button>
        ))}
      </div>
      <p className="story">{scenario.description}</p>

      {/* 跑道切换：每条跑道是一条独立交接样例，判定徽标随事实实时重算 */}
      <div className="lane-rail">
        {scenario.lanes.map((l) => {
          const active = l.id === laneId
          // 未选中跑道用原始数据给静态概览徽标
          const isCurrent = active
          return (
            <button
              key={l.id}
              className={`lane-chip ${active ? 'active' : ''}`}
              onClick={() => selectLane(l.id)}
            >
              <div className="lane-no">
                跑道 {l.laneNo} · {l.zone.label}
              </div>
              <div className="lane-title">{l.title}</div>
              {isCurrent &&
                attemptResults.map((r) => (
                  <span key={r.attempt.id} className={`badge ${r.verdict.status}`} style={{ marginRight: 6 }}>
                    <span className="dot" />
                    {r.verdict.label}
                  </span>
                ))}
            </button>
          )
        })}
      </div>

      <p className="story">
        <strong>教学情境：</strong>
        {lane.story}
      </p>

      <div className="grid main">
        {/* 左列：画面 + 时间条 */}
        <div style={{ display: 'grid', gap: 14 }}>
          <div className="card">
            <div className="controls-row" style={{ marginTop: 0 }}>
              <h2 style={{ margin: 0 }}>跑道画面</h2>
              <span className="spacer" style={{ flex: 1 }} />
              <div className="side-toggle" role="group" aria-label="观察角度">
                {(['inner', 'both', 'outer'] as const).map((s) => (
                  <button
                    key={s}
                    className={side === s ? 'active' : ''}
                    onClick={() => setSide(s)}
                  >
                    {SIDE_LABEL[s]}
                  </button>
                ))}
              </div>
            </div>
            <TrackView store={store} />
            <div className="legend">
              <span className="item">
                <span className="sw runner-in" /> 交棒人（蓝）
              </span>
              <span className="item">
                <span className="sw runner-out" /> 接棒人（橙）
              </span>
              <span className="item">
                <span className="sw baton" /> 棒（0.5m，黄）
              </span>
              <span className="item">
                <span className="sw zone" /> 交接区
              </span>
              <span className="item">
                <span className="sw blocked" /> 遮挡区
              </span>
            </div>
            <Timeline store={store} />
          </div>

          <DiffPanel store={store} />
          <FactEditorPanel store={store} />
        </div>

        {/* 右列：规则、事件、两侧主张、观察 */}
        <div className="side-panel">
          <RulesPanel store={store} />
          <EventsPanel store={store} />
          <ClaimsPanel store={store} />
          <ObservationPanel store={store} />
        </div>
      </div>

      <footer className="hint" style={{ marginTop: 24 }}>
        教学口径提示：「两人都碰着棒」= 共同持棒，发生在首次接触之后、完全松开之前；按默认规则它不是“已交上”。
        帧是离散采样，两帧之间发生的事只能给区间，补观察才能钉定——这正是两侧记录冲突的根源。
      </footer>
    </div>
  )
}
