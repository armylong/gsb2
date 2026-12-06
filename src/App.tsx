import { useEffect, useMemo, useState } from 'react'
import { Controls } from './components/Controls'
import { ComparisonPanel } from './components/ComparisonPanel'
import { PlanView } from './components/PlanView'
import { OutsideDetail } from './components/OutsideDetail'
import { RoomDetail } from './components/RoomDetail'
import { MethodPanel } from './components/MethodPanel'
import { ROOM_STATUS_LABEL, annotatePropagation, diffConfigs } from './model/compare'
import {
  INITIAL_SCENARIO,
  NODES,
  OPENINGS,
  SCENARIOS,
  cloneConfig,
} from './model/data'
import { solve } from './model/solver'
import { clearStored, loadStored, saveStored } from './model/storage'
import type { Config, ExteriorId } from './model/types'

interface AppState {
  working: Config
  baseline: Config | null
  baselineLabel: string
  scenarioId: string
  stepApplied: boolean
}

function initialState(): AppState {
  const params = new URLSearchParams(window.location.search)
  const scenarioParam = params.get('scenario')
  const preset = scenarioParam ? SCENARIOS.find((s) => s.id === scenarioParam) : undefined
  if (preset) {
    const applyStep = params.get('step') === '1'
    const base = cloneConfig(preset.config)
    const freeze = params.get('freeze') === '1'
    return {
      working: applyStep && preset.step ? preset.step.apply(base) : base,
      baseline: freeze ? cloneConfig(base) : null,
      baselineLabel: freeze ? `${preset.index} ${preset.name} · 原始` : '',
      scenarioId: preset.id,
      stepApplied: applyStep && !!preset.step,
    }
  }

  const stored = loadStored()
  if (stored?.working) {
    const scenario = SCENARIOS.find((s) => s.id === stored.scenarioId) ?? SCENARIOS[0]
    return {
      working: stored.working,
      baseline: stored.baseline ?? null,
      baselineLabel: stored.baselineLabel ?? '',
      scenarioId: scenario.id,
      stepApplied: stored.stepApplied ?? false,
    }
  }
  return {
    working: cloneConfig(INITIAL_SCENARIO.config),
    baseline: null,
    baselineLabel: '',
    scenarioId: INITIAL_SCENARIO.id,
    stepApplied: false,
  }
}

function cloneState(state: AppState): AppState {
  return {
    working: cloneConfig(state.working),
    baseline: state.baseline ? cloneConfig(state.baseline) : null,
    baselineLabel: state.baselineLabel,
    scenarioId: state.scenarioId,
    stepApplied: state.stepApplied,
  }
}

export function App() {
  const [state, setState] = useState<AppState>(initialState)
  const [selected, setSelected] = useState<string | null>(() => {
    const sel = new URLSearchParams(window.location.search).get('sel')
    return sel && NODES[sel] ? sel : null
  })
  const [snapshotCode, setSnapshotCode] = useState<string | null>(null)
  const [showGhost, setShowGhost] = useState(true)
  const [payloadOpen, setPayloadOpen] = useState(false)

  const solution = useMemo(() => solve(state.working), [state.working])
  const baselineSolution = useMemo(
    () => (state.baseline ? solve(state.baseline) : null),
    [state.baseline],
  )
  const comparison = useMemo(() => {
    const diff = diffConfigs(state.baseline, state.working)
    return annotatePropagation(diff, baselineSolution, solution)
  }, [state.baseline, state.working, baselineSolution, solution])

  useEffect(() => {
    saveStored({
      working: state.working,
      baseline: state.baseline,
      baselineLabel: state.baselineLabel,
      scenarioId: state.scenarioId,
      stepApplied: state.stepApplied,
    })
  }, [state])

  const scenario = SCENARIOS.find((s) => s.id === state.scenarioId) ?? SCENARIOS[0]

  const updateWorking = (mutator: (next: Config) => void) => {
    setState((prev) => {
      const next = cloneState(prev)
      mutator(next.working)
      return next
    })
  }

  const setOutside = (id: ExteriorId, value: number) =>
    updateWorking((cfg) => {
      cfg.outside[id] = value
    })

  const toggleOpen = (id: string) =>
    updateWorking((cfg) => {
      const s = cfg.openings[id]
      s.open = !s.open
      if (!s.open) s.fanOn = false
    })

  const setSize = (id: string, value: number) =>
    updateWorking((cfg) => {
      cfg.openings[id].size = value
    })

  const toggleFan = (id: string) =>
    updateWorking((cfg) => {
      cfg.openings[id].fanOn = !cfg.openings[id].fanOn
    })

  const reverseFan = (id: string) =>
    updateWorking((cfg) => {
      const s = cfg.openings[id]
      s.fanDir = s.fanDir === 1 ? -1 : 1
    })

  const freeze = () => {
    setState((prev) => {
      const next = cloneState(prev)
      next.baseline = cloneConfig(next.working)
      next.baselineLabel = `${scenario.index} ${scenario.name}${prev.stepApplied ? ' · 操作后' : ''}`
      return next
    })
    setSnapshotCode(null)
  }

  const restoreBaseline = () => {
    setState((prev) => {
      if (!prev.baseline) return prev
      const next = cloneState(prev)
      next.working = cloneConfig(prev.baseline)
      return next
    })
  }

  const clearBaseline = () => {
    setState((prev) => {
      const next = cloneState(prev)
      next.baseline = null
      next.baselineLabel = ''
      return next
    })
  }

  const loadScenario = (id: string, applyStep = false) => {
    const target = SCENARIOS.find((s) => s.id === id)
    if (!target) return
    setState((prev) => {
      const next = cloneState(prev)
      const base = cloneConfig(target.config)
      next.working = applyStep && target.step ? target.step.apply(base) : base
      next.scenarioId = id
      next.stepApplied = applyStep && target.step ? true : false
      next.baseline = null
      next.baselineLabel = ''
      return next
    })
    setSelected(null)
    setSnapshotCode(null)
  }

  const applyScenarioStep = () => {
    if (!scenario.step) return
    setState((prev) => {
      const next = cloneState(prev)
      if (!next.baseline) {
        // 执行对照步骤前自动冻结一份原始布置，保证前后可比
        next.baseline = cloneConfig(prev.working)
        next.baselineLabel = `${scenario.index} ${scenario.name} · 执行前`
      }
      next.working = scenario.step!.apply(cloneConfig(prev.working))
      next.stepApplied = true
      return next
    })
  }

  const resetAll = () => {
    clearStored()
    setState({
      working: cloneConfig(SCENARIOS[0].config),
      baseline: null,
      baselineLabel: '',
      scenarioId: SCENARIOS[0].id,
      stepApplied: false,
    })
    setSelected(null)
    setSnapshotCode(null)
    setShowGhost(true)
  }

  const resetWorkingToScenario = () => {
    setState((prev) => {
      const next = cloneState(prev)
      next.working = cloneConfig(scenario.config)
      next.stepApplied = false
      return next
    })
    setSelected(null)
  }

  const copySnapshot = async () => {
    try {
      await navigator.clipboard.writeText(JSON.stringify(state.working, null, 2))
      setSnapshotCode('已复制到剪贴板')
    } catch {
      setSnapshotCode('复制失败：可展开下方查看')
      setPayloadOpen(true)
    }
  }

  const roomStatusCounts = (['flowing', 'quiet', 'cancelled', 'isolated', 'disconnected', 'noExterior'] as const).map(
    (status) => ({
      status,
      count: Object.values(solution.rooms).filter((r) => r.status === status).length,
    }),
  )

  const chatter = state.baseline
    ? comparison.directChanges.length > 0
      ? `与原始快照相比：${comparison.directChanges.length} 处直接改动，${
          comparison.affected.filter((a) => NODES[a.nodeId]?.kind !== 'outside' && a.reach).length
        } 个房间结果改变。`
      : '当前布置与原始快照相同。'
    : '尚未冻结原始布置，可随时对照自己的操作。'

  return (
    <div className="app">
      <header className="app-head">
        <div>
          <h1>教室空气流动 · 示意台</h1>
          <p className="subtitle">
            程序内置假图与简化口径：只解释“开哪扇窗、哪扇门、风机朝哪”会怎样改变走向，不做真实建筑模拟。
          </p>
        </div>
        <div className="head-actions">
          <button type="button" className="action ghost" onClick={resetAll}>
            全部复位
          </button>
        </div>
      </header>

      <section className="scenario-bar">
        <div className="scenario-list" role="tablist" aria-label="练习场景">
          {SCENARIOS.map((s) => (
            <button
              type="button"
              role="tab"
              aria-selected={s.id === scenario.id}
              key={s.id}
              className={`scenario-tab${s.id === scenario.id ? ' active' : ''}`}
              onClick={() => loadScenario(s.id)}
            >
              <span className="scenario-index">{s.index}</span>
              <span className="scenario-name">{s.name}</span>
            </button>
          ))}
        </div>
      </section>

      <main className="layout">
        <div className="column main-col">
          <div className="scenario-card">
            <div className="scenario-card-head">
              <div>
                <h2>
                  {scenario.index} {scenario.name} <span className="tagline">{scenario.tagline}</span>
                </h2>
                <p>{scenario.description}</p>
              </div>
              <div className="scenario-buttons">
                <button type="button" className="action ghost" onClick={resetWorkingToScenario}>
                  复位到本练习初始布置
                </button>
              </div>
            </div>
            {scenario.step ? (
              <div className={`step-box${state.stepApplied ? ' applied' : ''}`}>
                <div className="step-text">
                  <strong>{state.stepApplied ? '已执行：' : '可执行操作：'}</strong>
                  {scenario.step.label}
                  <div className="step-hint">{scenario.step.hint}</div>
                </div>
                <button type="button" className="action primary" onClick={applyScenarioStep} disabled={state.stepApplied}>
                  {state.stepApplied ? '已执行' : '执行这一步'}
                </button>
              </div>
            ) : null}
            <div className="watch-line">
              <span className="watch-tag">看什么</span>
              {scenario.watch}
            </div>
            <div className="state-line">{chatter}</div>
          </div>

          <PlanView
            solution={solution}
            comparison={comparison}
            selected={selected}
            onSelect={setSelected}
            onToggleOpening={toggleOpen}
            onToggleFan={toggleFan}
            showBaselineGhost={showGhost}
          />

          <MethodPanel />

          <div className="summary-strip">
            <div className="summary-cell">
              <span className="summary-label">总送入</span>
              <span className="summary-value">{formatTotal(solution, 'in')}</span>
            </div>
            <div className="summary-cell">
              <span className="summary-label">总排出</span>
              <span className="summary-value">{formatTotal(solution, 'out')}</span>
            </div>
            <div className="summary-cell">
              <span className="summary-label">可确认流向的连线</span>
              <span className="summary-value">
                {Object.values(solution.edges).filter((e) => e.status === 'flowing').length} / {OPENINGS.length}
              </span>
            </div>
            <div className="summary-cell status-cell">
              <span className="summary-label">
                房间状态 · {Object.values(solution.rooms).filter((r) => r.status !== 'flowing').length} 间非流向
              </span>
              <div className="status-bars">
                {roomStatusCounts
                  .filter((c) => c.count > 0)
                  .map((c) => (
                    <span className={`status-pill st-pill-${c.status}`} key={c.status}>
                      {ROOM_STATUS_LABEL[c.status]} {c.count}
                    </span>
                  ))}
              </div>
            </div>
          </div>
        </div>

        <div className="column side-col">
          <Controls
            working={state.working}
            solution={solution}
            selected={selected}
            onOutsideChange={setOutside}
            onToggleOpen={toggleOpen}
            onSizeChange={setSize}
            onToggleFan={toggleFan}
            onReverseFan={reverseFan}
            onSelect={setSelected}
          />
          {selected && NODES[selected]?.kind === 'outside' ? (
            <OutsideDetail selected={selected} solution={solution} onClose={() => setSelected(null)} />
          ) : selected && solution.rooms[selected] ? (
            <RoomDetail selected={selected} solution={solution} onClose={() => setSelected(null)} />
          ) : (
            <div className="panel empty-room-panel">
              <div className="panel-head">
                <h2>房间明细</h2>
              </div>
              <div className="empty-hint">
                点图上任意一间房，查看「哪里送进来、哪里排走」，以及两边是否对得上。
                压力相当或封闭的房间会标出「安静 / 无确认流向」。
              </div>
            </div>
          )}
          <ComparisonPanel
            solution={solution}
            comparison={comparison}
            baselineLabel={state.baselineLabel}
            onFreeze={freeze}
            onRestoreBaseline={restoreBaseline}
            onClearBaseline={clearBaseline}
            showGhost={showGhost}
            onToggleGhost={setShowGhost}
          />
          <div className="panel payload-panel">
            <button type="button" className="payload-toggle" onClick={() => setPayloadOpen((v) => !v)}>
              {payloadOpen ? '▾' : '▸'} 原始布置快照数据（本地）
            </button>
            {payloadOpen ? (
              <div className="payload-body">
                <p className="muted">
                  快照存在浏览器本地，无需导入导出；下方只读文本便于排查与教学对照，格式固定，不含任何外部资料。
                </p>
                <pre className="payload-pre">{JSON.stringify(state.baseline ?? state.working, null, 2)}</pre>
                <div className="payload-actions">
                  <button type="button" className="action ghost" onClick={copySnapshot}>
                    复制这份布置
                  </button>
                  {snapshotCode ? <span className="muted">{snapshotCode}</span> : null}
                </div>
              </div>
            ) : null}
          </div>
        </div>
      </main>

      <footer className="app-foot">
        <span>简化口径：每条连线看作一根管道，流量 ∝ 开度 ×（压差 + 风头），内部节点按“进出总量相等”求出压力。</span>
        <span>全部数据由本页内置的几间房假图与固定练习生成，可复位。</span>
      </footer>
    </div>
  )
}

function formatTotal(solution: ReturnType<typeof solve>, dir: 'in' | 'out'): string {
  const total = Object.values(solution.rooms).reduce(
    (s, r) => s + (dir === 'in' ? r.totalIn : r.totalOut),
    0,
  )
  return total.toFixed(1)
}
