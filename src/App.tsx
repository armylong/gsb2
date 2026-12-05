import { useEffect, useMemo, useState } from 'react'
import { ConstraintsCard } from './components/ConstraintsCard'
import { HistoryPanel } from './components/HistoryPanel'
import { PlannerPanel } from './components/PlannerPanel'
import { RosterCard } from './components/RosterCard'
import { RuleGuide } from './components/RuleGuide'
import { BookIcon } from './components/icons'
import { ALL_STUDENT_IDS, SEED_RECORDS, STUDENTS } from './engine/data'
import { createConfirmedRecord } from './engine/explain'
import { pairKey, edgeKeyOf } from './engine/history'
import { solvePlans } from './engine/pairing'
import { loadExtraRounds, saveExtraRounds } from './engine/storage'
import { drawSeed, nextId } from './engine/rng'
import type {
  CandidatePlan,
  ConflictFix,
  LockedPair,
  MustPair,
  PreservePlan,
  RolePair,
  RoundRecord,
  SepGroup,
  SolveInput,
} from './engine/types'

const DEFAULT_SEED = 42
const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']

function todayLabel(): string {
  const d = new Date()
  return `${d.getMonth() + 1}月${d.getDate()}日 ${WEEKDAYS[d.getDay()]}`
}

export default function App() {
  // 已确认的演练记录：内置两轮 + 本机浏览器里用户确认追加的轮次
  const [extraRounds, setExtraRounds] = useState<RoundRecord[]>(() => loadExtraRounds())
  const records = useMemo<RoundRecord[]>(() => [...SEED_RECORDS, ...extraRounds], [extraRounds])

  useEffect(() => {
    saveExtraRounds(extraRounds)
  }, [extraRounds])

  // 名单与规则
  const [selectedIds, setSelectedIds] = useState<string[]>(ALL_STUDENT_IDS.slice())
  const [seed, setSeed] = useState<number>(DEFAULT_SEED)
  const [mustPairs, setMustPairs] = useState<MustPair[]>([])
  const [sepGroups, setSepGroups] = useState<SepGroup[]>([])
  const [locks, setLocks] = useState<LockedPair[]>([])
  const [removedIds, setRemovedIds] = useState<string[]>([])

  // 采用的候选 + 移出重排时的上一版快照
  const [chosenKey, setChosenKey] = useState<string | null>(null)
  const [preserve, setPreserve] = useState<PreservePlan | null>(null)

  // 记录面板与确认反馈
  const [activeRecordId, setActiveRecordId] = useState<string>(SEED_RECORDS[0].id)
  const [justConfirmed, setJustConfirmed] = useState<RoundRecord | null>(null)

  const activeIds = useMemo(
    () => selectedIds.filter((id) => STUDENTS.some((s) => s.id === id) && !removedIds.includes(id)),
    [selectedIds, removedIds],
  )

  const preserveKeys = useMemo(
    () => new Set((preserve?.pairs ?? []).map((p) => edgeKeyOf(p))),
    [preserve],
  )

  const solveInput = useMemo<SolveInput>(
    () => ({
      students: STUDENTS,
      records,
      participantIds: selectedIds,
      removedIds,
      mustPairs,
      sepGroups,
      locks,
      seed,
      preserve,
      topK: 6,
    }),
    [records, selectedIds, removedIds, mustPairs, sepGroups, locks, seed, preserve],
  )

  const result = useMemo(() => solvePlans(solveInput), [solveInput])

  const selectedPlan: CandidatePlan | null = useMemo(() => {
    if (!result.feasible) return null
    return result.plans.find((p) => p.key === chosenKey) ?? result.plans[0] ?? null
  }, [result, chosenKey])

  /* ---------------- 名单操作 ---------------- */

  const toggleParticipant = (id: string) => {
    setSelectedIds((ids) => (ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id]))
  }

  const handleRemoveTemp = (id: string) => {
    if (!selectedPlan) return
    // 快照当前采用方案，供重排时尽量保住其他组
    setPreserve({
      pairs: selectedPlan.pairs.map((p) => ({ ...p })),
      observerId: selectedPlan.observerId,
    })
    setRemovedIds((prev) => (prev.includes(id) ? prev : [...prev, id]))
    setChosenKey(null)
  }

  const handleRestoreStudent = (id: string) => {
    const next = removedIds.filter((x) => x !== id)
    setRemovedIds(next)
    if (next.length === 0) setPreserve(null)
  }

  const handleRestoreAllRemoved = () => {
    setRemovedIds([])
    setPreserve(null)
  }

  /* ---------------- 约定操作 ---------------- */

  const handleAddMust = (a: string, b: string): string | null => {
    const key = pairKey(a, b)
    if (mustPairs.some((m) => pairKey(m.a, m.b) === key)) {
      return '这两位同学已经有一条必同组约定了，不用重复添加。'
    }
    if (locks.some((l) => pairKey(l.a, l.b) === key)) {
      return '这一对已经锁定为说定的组合，不用再加必同组约定。'
    }
    setMustPairs((ms) => [...ms, { id: nextId('must'), a, b }])
    return null
  }

  const handleAddSep = (memberIds: string[]) => {
    setSepGroups((gs) => [...gs, { id: nextId('sep'), memberIds: memberIds.slice() }])
  }

  const handleToggleLockPair = (pair: RolePair) => {
    const key = edgeKeyOf(pair)
    const existing = locks.find((l) => pairKey(l.a, l.b) === key)
    if (existing) {
      setLocks((ls) => ls.filter((l) => l.id !== existing.id))
      return
    }
    // 锁定时把当前位置一起固定，符合「已经说定的一对」
    setLocks((ls) => [
      ...ls,
      { id: nextId('lock'), a: pair.lead, b: pair.respond, lead: pair.lead, respond: pair.respond },
    ])
  }

  const handleConflictFix = (fix: ConflictFix) => {
    switch (fix.action) {
      case 'remove-must':
        setMustPairs((ms) => ms.filter((m) => m.id !== fix.targetId))
        break
      case 'remove-sep':
        setSepGroups((gs) => gs.filter((g) => g.id !== fix.targetId))
        break
      case 'unlock':
        setLocks((ls) => ls.filter((l) => l.id !== fix.targetId))
        break
      case 'restore-removed':
        handleRestoreStudent(fix.targetId)
        break
      case 'include-student':
        setSelectedIds((ids) => (ids.includes(fix.targetId) ? ids : [...ids, fix.targetId]))
        break
    }
  }

  const handleResetRules = () => {
    setSelectedIds(ALL_STUDENT_IDS.slice())
    setSeed(DEFAULT_SEED)
    setMustPairs([])
    setSepGroups([])
    setLocks([])
    setRemovedIds([])
    setPreserve(null)
    setChosenKey(null)
    setJustConfirmed(null)
  }

  /* ---------------- 确认入库 / 记录 ---------------- */

  const handleConfirm = () => {
    if (!selectedPlan) return
    const record = createConfirmedRecord(
      selectedPlan,
      solveInput,
      `今日演练 · 第 ${extraRounds.length + 1} 轮`,
      todayLabel(),
    )
    setExtraRounds((rs) => [...rs, record])
    setActiveRecordId(record.id)
    setJustConfirmed(record)
    setChosenKey(null)
  }

  const handleResetExtraRounds = () => {
    setExtraRounds([])
    setActiveRecordId(SEED_RECORDS[0].id)
    setJustConfirmed(null)
  }

  const goHistory = () => {
    document.getElementById('history-card')?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }

  const allRecords = useMemo<RoundRecord[]>(() => [...SEED_RECORDS, ...extraRounds], [extraRounds])

  return (
    <div className="app-shell">
      <header className="site-header">
        <div className="site-header__inner">
          <div className="brand">
            <span className="brand__mark" aria-hidden>
              <BookIcon width={26} height={26} />
            </span>
            <div className="brand__text">
              <h1>短句分组练 · 配对排法工作台</h1>
              <p>把两位同学临时配成「起读 + 接读」一对，尽量避开最近两轮的老组合；规则、候选和理由都摆到台面上。</p>
            </div>
          </div>
          <div className="header-badges">
            <span className="header-badge">React + TypeScript</span>
            <span className="header-badge">本地运行</span>
            <span className="header-badge header-badge--soft">假名名单 · 记录只存本机浏览器</span>
          </div>
        </div>
      </header>

      <main className="page">
        <RuleGuide />

        <div className="layout-grid">
          <div className="layout-col layout-col--left">
            <RosterCard
              students={STUDENTS}
              records={records}
              selectedIds={selectedIds}
              removedIds={removedIds}
              onToggle={toggleParticipant}
              onSelectAll={() => setSelectedIds(ALL_STUDENT_IDS.slice())}
              onSelectNone={() => setSelectedIds([])}
              onRemoveTemp={handleRemoveTemp}
              onRestore={handleRestoreStudent}
            />
            <ConstraintsCard
              students={STUDENTS}
              seed={seed}
              onSeedChange={setSeed}
              onDice={() => setSeed(drawSeed())}
              mustPairs={mustPairs}
              onAddMust={handleAddMust}
              onRemoveMust={(id) => setMustPairs((ms) => ms.filter((m) => m.id !== id))}
              sepGroups={sepGroups}
              onAddSep={handleAddSep}
              onRemoveSep={(id) => setSepGroups((gs) => gs.filter((g) => g.id !== id))}
              onResetRules={handleResetRules}
            />
          </div>

          <div className="layout-col layout-col--right">
            <PlannerPanel
              result={result}
              students={STUDENTS}
              records={records}
              activeIds={activeIds}
              removedIds={removedIds}
              locks={locks}
              selectedPlan={selectedPlan}
              adoptedKey={selectedPlan?.key ?? null}
              preserveKeys={preserveKeys}
              justConfirmed={justConfirmed}
              onAdopt={(plan) => setChosenKey(plan.key)}
              onToggleLockPair={handleToggleLockPair}
              onUnlock={(id) => setLocks((ls) => ls.filter((l) => l.id !== id))}
              onRestoreStudent={handleRestoreStudent}
              onRestoreAllRemoved={handleRestoreAllRemoved}
              onFixConflict={handleConflictFix}
              onConfirm={handleConfirm}
              onGoHistory={goHistory}
            />
            <HistoryPanel
              records={allRecords}
              students={STUDENTS}
              activeId={activeRecordId}
              onSelect={setActiveRecordId}
              onResetExtra={handleResetExtraRounds}
            />
          </div>
        </div>
      </main>

      <footer className="site-footer">
        <p>
          配对引擎为纯 TypeScript 实现（枚举全部合法排法后按公开口径排序），同名单 / 规则 / 抽签号结果可复现。
          本页所有同学均为假名，刷新页面后本次确认的记录仍保留在本机，可用「清空本次记录」回到内置两轮。
        </p>
      </footer>
    </div>
  )
}
