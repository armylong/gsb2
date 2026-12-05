import { useState } from 'react'
import type { MustPair, SepGroup, Student } from '../engine/types'
import { Button, Card } from './ui'
import { DiceIcon, LinkIcon, SplitIcon, XIcon } from './icons'

interface ConstraintsCardProps {
  students: Student[]
  seed: number
  onSeedChange: (seed: number) => void
  onDice: () => void
  mustPairs: MustPair[]
  onAddMust: (a: string, b: string) => string | null
  onRemoveMust: (id: string) => void
  sepGroups: SepGroup[]
  onAddSep: (memberIds: string[]) => void
  onRemoveSep: (id: string) => void
  onResetRules: () => void
}

export function ConstraintsCard({
  students,
  seed,
  onSeedChange,
  onDice,
  mustPairs,
  onAddMust,
  onRemoveMust,
  sepGroups,
  onAddSep,
  onRemoveSep,
  onResetRules,
}: ConstraintsCardProps) {
  const nameOf = (id: string) => students.find((s) => s.id === id)?.name ?? id

  const [mustA, setMustA] = useState('')
  const [mustB, setMustB] = useState('')
  const [mustError, setMustError] = useState<string | null>(null)
  const [sepDraft, setSepDraft] = useState<string[]>([])

  const submitMust = () => {
    if (!mustA || !mustB) {
      setMustError('请先选择两位同学。')
      return
    }
    if (mustA === mustB) {
      setMustError('两位同学不能是同一个人。')
      return
    }
    const err = onAddMust(mustA, mustB)
    if (err) {
      setMustError(err)
      return
    }
    setMustError(null)
    setMustA('')
    setMustB('')
  }

  const toggleSepDraft = (id: string) => {
    setSepDraft((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]))
  }

  const saveSep = () => {
    if (sepDraft.length < 2) return
    onAddSep(sepDraft)
    setSepDraft([])
  }

  return (
    <Card
      id="constraints-card"
      title={
        <>
          <SplitIcon width={18} height={18} />
          抽签号与约定
        </>
      }
      className="constraints-card"
    >
      {/* 起始抽签号 */}
      <div className="seed-block">
        <label className="field-label" htmlFor="seed-input">
          起始抽签号
        </label>
        <div className="seed-row">
          <input
            id="seed-input"
            data-testid="seed-input"
            className="text-input seed-input"
            type="number"
            min={0}
            step={1}
            value={seed}
            onChange={(e) => {
              const v = Number.parseInt(e.target.value, 10)
              if (Number.isFinite(v)) onSeedChange(v)
            }}
          />
          <Button variant="default" size="md" onClick={onDice} testId="seed-dice" title="随机换一个抽签号">
            <DiceIcon width={16} height={16} />
            换号
          </Button>
        </div>
        <p className="hint-text">
          同样的名单、规则和抽签号，候选列表的先后顺序完全一致；抽签号只决定同分排法的顺序。
        </p>
      </div>

      <div className="card-divider" />

      {/* 必须同组 */}
      <div className="constraint-block">
        <h3 className="block-title">
          <LinkIcon width={15} height={15} />
          要求某两人今天一起
        </h3>
        <div className="must-form">
          <select
            className="text-input select"
            data-testid="must-a"
            value={mustA}
            onChange={(e) => setMustA(e.target.value)}
            aria-label="必同组第一位同学"
          >
            <option value="">选择同学 A</option>
            {students.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}（{s.level} 级）
              </option>
            ))}
          </select>
          <span className="must-form__cross">×</span>
          <select
            className="text-input select"
            data-testid="must-b"
            value={mustB}
            onChange={(e) => setMustB(e.target.value)}
            aria-label="必同组第二位同学"
          >
            <option value="">选择同学 B</option>
            {students.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}（{s.level} 级）
              </option>
            ))}
          </select>
          <Button variant="primary" size="sm" onClick={submitMust} testId="add-must">
            添加约定
          </Button>
        </div>
        {mustError && (
          <p className="form-error" data-testid="must-error">
            {mustError}
          </p>
        )}
        {mustPairs.length > 0 ? (
          <ul className="constraint-chips" data-testid="must-list">
            {mustPairs.map((m) => (
              <li key={m.id} className="constraint-chip constraint-chip--must" data-testid={`must-chip-${m.id}`}>
                <LinkIcon width={13} height={13} />
                <span>
                  {nameOf(m.a)} × {nameOf(m.b)}
                </span>
                <button
                  type="button"
                  className="chip-x"
                  onClick={() => onRemoveMust(m.id)}
                  data-testid={`remove-must-${m.id}`}
                  aria-label={`删除必同组约定 ${nameOf(m.a)} ${nameOf(m.b)}`}
                >
                  <XIcon width={12} height={12} />
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="hint-text hint-text--muted">还没有必同组约定；添加后，所有候选都会让这两人成对。</p>
        )}
      </div>

      <div className="card-divider" />

      {/* 必须错开组 */}
      <div className="constraint-block">
        <h3 className="block-title">
          <SplitIcon width={15} height={15} />
          设一组必须错开的人
        </h3>
        <p className="hint-text">勾选同一组里的同学，他们之中任意两人都不会被配成一对（可建多组）。</p>
        <div className="sep-picker" data-testid="sep-picker">
          {students.map((s) => {
            const active = sepDraft.includes(s.id)
            return (
              <button
                key={s.id}
                type="button"
                className={`sep-chip ${active ? 'is-active' : ''}`}
                onClick={() => toggleSepDraft(s.id)}
                data-testid={`sep-toggle-${s.id}`}
                aria-pressed={active}
              >
                {s.name}
              </button>
            )
          })}
        </div>
        <div className="sep-save-row">
          <Button
            variant="primary"
            size="sm"
            onClick={saveSep}
            disabled={sepDraft.length < 2}
            testId="save-sep"
          >
            保存错开组（已选 {sepDraft.length} 人）
          </Button>
          {sepDraft.length > 0 && (
            <button type="button" className="link-btn" onClick={() => setSepDraft([])}>
              清空选择
            </button>
          )}
        </div>

        {sepGroups.length > 0 && (
          <ul className="sep-groups" data-testid="sep-list">
            {sepGroups.map((g, gi) => (
              <li key={g.id} className="sep-group-card" data-testid={`sep-group-${g.id}`}>
                <div className="sep-group-card__head">
                  <span className="sep-group-card__title">错开组 {gi + 1}（{g.memberIds.length} 人）</span>
                  <button
                    type="button"
                    className="chip-x"
                    onClick={() => onRemoveSep(g.id)}
                    data-testid={`delete-sep-${g.id}`}
                    aria-label={`删除错开组 ${gi + 1}`}
                  >
                    <XIcon width={13} height={13} />
                  </button>
                </div>
                <div className="constraint-chips constraint-chips--wrap">
                  {g.memberIds.map((id) => (
                    <span key={id} className="constraint-chip constraint-chip--sep">
                      {nameOf(id)}
                    </span>
                  ))}
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="card-divider" />
      <Button variant="ghost" size="sm" onClick={onResetRules} testId="reset-rules" className="reset-rules-btn">
        重置本轮规则（保留已确认记录）
      </Button>
    </Card>
  )
}
