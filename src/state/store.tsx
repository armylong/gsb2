import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useReducer,
  type ReactNode,
} from 'react'
import type {
  Correction,
  FreezeSnapshot,
  MatchResult,
  PersistedState,
  ReviewStatus,
  RuleSet,
} from '../types'
import { SCENARIOS, initialScenarioState } from '../data/scenarios'

const STORAGE_KEY = 'debate-review-v1'
const VERSION = 1

export type Action =
  | { type: 'switchScenario'; scenarioId: string }
  | { type: 'updateRules'; rules: RuleSet }
  | { type: 'updateTieSeed'; matchId: string; teamId: string; itemId: string; value: number | null }
  | {
      type: 'addCorrection'
      correction: Omit<Correction, 'id' | 'createdAt' | 'applied'>
    }
  | { type: 'removeCorrection'; correctionId: string }
  | { type: 'confirmMatch'; matchId: string }
  | { type: 'reopenMatch'; matchId: string }
  | { type: 'freezeMatch'; matchId: string; snapshot: FreezeSnapshot }
  | { type: 'resetScenario' }
  | { type: 'resetAll' }

function freshState(): PersistedState {
  const scenarios: PersistedState['scenarios'] = {}
  for (const s of SCENARIOS) scenarios[s.id] = initialScenarioState(s)
  return { version: VERSION, activeScenarioId: SCENARIOS[0].id, scenarios }
}

function load(): PersistedState {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return freshState()
    const parsed = JSON.parse(raw) as PersistedState
    if (parsed.version !== VERSION || !parsed.scenarios) return freshState()
    // 数据结构升级时缺失的赛例补初始值
    for (const s of SCENARIOS) {
      if (!parsed.scenarios[s.id]) parsed.scenarios[s.id] = initialScenarioState(s)
    }
    return parsed
  } catch {
    return freshState()
  }
}

function reducer(state: PersistedState, action: Action): PersistedState {
  const sid = state.activeScenarioId
  const cur = state.scenarios[sid]

  switch (action.type) {
    case 'switchScenario':
      return { ...state, activeScenarioId: action.scenarioId }

    case 'updateRules': {
      // 改规则后，未冻结、未确认的场次标“待复核”；已确认场次保持已核，由记分员自行决定是否重开
      const reviews: Record<string, ReviewStatus> = {}
      for (const m of SCENARIOS.find((s) => s.id === sid)!.matches) {
        const frozen = Boolean(cur.freezes[m.id])
        const status = cur.reviews[m.id] ?? 'pending'
        if (!frozen && status === 'pending') reviews[m.id] = 'recheck'
        else reviews[m.id] = status
      }
      return {
        ...state,
        scenarios: {
          ...state.scenarios,
          [sid]: { ...cur, rules: action.rules, reviews },
        },
      }
    }

    case 'updateTieSeed': {
      const matchTie = structuredClone(cur.tieSeeds)
      matchTie[action.matchId] ??= {}
      matchTie[action.matchId][action.teamId] ??= {}
      matchTie[action.matchId][action.teamId][action.itemId] = action.value
      return {
        ...state,
        scenarios: { ...state.scenarios, [sid]: { ...cur, tieSeeds: matchTie } },
      }
    }

    case 'addCorrection': {
      const correction: Correction = {
        ...action.correction,
        id: `cor-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        createdAt: Date.now(),
        applied: false,
      }
      return {
        ...state,
        scenarios: {
          ...state.scenarios,
          [sid]: { ...cur, corrections: [...cur.corrections, correction] },
        },
      }
    }

    case 'removeCorrection':
      return {
        ...state,
        scenarios: {
          ...state.scenarios,
          [sid]: {
            ...cur,
            corrections: cur.corrections.filter((c) => c.id !== action.correctionId),
          },
        },
      }

    case 'confirmMatch': {
      // 确认：本场未确认的模拟更正转为已生效
      const corrections = cur.corrections.map((c) =>
        c.matchId === action.matchId && !c.applied ? { ...c, applied: true } : c,
      )
      return {
        ...state,
        scenarios: {
          ...state.scenarios,
          [sid]: {
            ...cur,
            corrections,
            reviews: { ...cur.reviews, [action.matchId]: 'confirmed' },
          },
        },
      }
    }

    case 'reopenMatch':
      return {
        ...state,
        scenarios: {
          ...state.scenarios,
          [sid]: {
            ...cur,
            reviews: { ...cur.reviews, [action.matchId]: 'recheck' },
          },
        },
      }

    case 'freezeMatch':
      return {
        ...state,
        scenarios: {
          ...state.scenarios,
          [sid]: {
            ...cur,
            freezes: { ...cur.freezes, [action.matchId]: action.snapshot },
            reviews: { ...cur.reviews, [action.matchId]: 'confirmed' },
          },
        },
      }

    case 'resetScenario':
      return {
        ...state,
        scenarios: { ...state.scenarios, [sid]: initialScenarioState(SCENARIOS.find((s) => s.id === sid)!) },
      }

    case 'resetAll':
      return freshState()

    default:
      return state
  }
}

interface StoreValue {
  state: PersistedState
  dispatch: React.Dispatch<Action>
}

const StoreContext = createContext<StoreValue | null>(null)

export function StoreProvider({ children }: { children: ReactNode }) {
  const [state, dispatch] = useReducer(reducer, undefined, load)

  useEffect(() => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state))
  }, [state])

  const value = useMemo(() => ({ state, dispatch }), [state])
  return <StoreContext.Provider value={value}>{children}</StoreContext.Provider>
}

export function useStore(): StoreValue {
  const ctx = useContext(StoreContext)
  if (!ctx) throw new Error('useStore 必须在 StoreProvider 内使用')
  return ctx
}

/** 当前赛例的便捷选择器 */
export function useScenarioState() {
  const { state } = useStore()
  const scenario = SCENARIOS.find((s) => s.id === state.activeScenarioId)!
  const scenarioState = state.scenarios[scenario.id]
  return { scenario, scenarioState }
}

/** 组装冻结快照 */
export function buildSnapshot(
  scenarioId: string,
  matchId: string,
  rules: RuleSet,
  appliedCorrections: Correction[],
  matchResult: MatchResult,
): FreezeSnapshot {
  return {
    scenarioId,
    matchId,
    frozenAt: Date.now(),
    rules: structuredClone(rules),
    appliedCorrections: structuredClone(appliedCorrections),
    matchResult: structuredClone(matchResult),
  }
}
