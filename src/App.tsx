import { useEffect } from 'react'
import { useReplacer } from './state/useReplacer'
import { RulePanel } from './components/RulePanel'
import { LabelCard } from './components/LabelCard'
import { HistoryPanel } from './components/HistoryPanel'

export default function App() {
  const replacer = useReplacer()
  const {
    data,
    storageSource,
    savedAt,
    ruleStatuses,
    labelMatches,
    selection,
    selectedCount,
    totalHitCount,
    jump,
    activeLabelId,
    setActiveLabelId,
    toggleSelect,
    setSelectionFor,
    selectAll,
    clearSelection,
    apply,
    undo,
    jumpTo,
    updateRule,
    addRule,
    removeRule,
    moveRule,
    updateLabel,
    addLabel,
    removeLabel,
    resetAll,
  } = replacer

  // 跳转：切换展签、滚动并触发高亮闪烁
  useEffect(() => {
    if (!jump) return
    if (jump.labelId) setActiveLabelId(jump.labelId)
  }, [jump, setActiveLabelId])

  const ruleSummaries = data.rules.map((r) => ({ id: r.id, name: r.name }))
  const errorCount = data.rules.filter(
    (r) => ruleStatuses[r.id]?.findError || ruleStatuses[r.id]?.replaceError,
  ).length

  return (
    <div className="app">
      <header className="topbar">
        <div>
          <h1>展签通配替换台</h1>
          <p className="subtitle">
            先看差异再决定改哪处 · 通配符 <code>? * +</code> · 分组 <code>[ ]</code> 配合
            <code> $1</code> 引用
          </p>
        </div>
        <div className="topbar-status">
          <span className="save-state" role="status">
            {storageSource === 'storage' ? '已载入本地保存' : '示例数据（未保存过）'}
            {savedAt ? ` · 最近保存 ${new Date(savedAt).toLocaleTimeString('zh-CN', { hour12: false })}` : ''}
          </span>
          <button
            type="button"
            className="btn btn-danger"
            onClick={() => {
              if (window.confirm('恢复为内置示例并清空本地保存？当前规则、稿子与记录都会丢失。')) resetAll()
            }}
          >
            恢复示例
          </button>
        </div>
      </header>

      {errorCount > 0 && (
        <div className="banner banner-warn" role="alert">
          有 {errorCount} 条规则写错（见下方红色提示，已标注出错位置），这些规则暂不参与匹配。
        </div>
      )}

      <main className="layout">
        <div className="col col-rules">
          <RulePanel
            rules={data.rules}
            statuses={ruleStatuses}
            jumpRuleId={jump?.ruleId}
            jumpNonce={jump?.nonce}
            onUpdate={updateRule}
            onAdd={addRule}
            onRemove={removeRule}
            onMove={moveRule}
          />
        </div>

        <div className="col col-labels">
          <section className="panel" aria-label="展签与命中">
            <header className="panel-head">
              <h2>展签（{labelMatches.length}）</h2>
              <div className="head-actions">
                <button type="button" className="btn" onClick={addLabel}>
                  ＋ 新展签
                </button>
                <button type="button" className="btn" onClick={selectAll} disabled={totalHitCount === 0}>
                  全选可应用命中
                </button>
                <button type="button" className="btn" onClick={clearSelection} disabled={selectedCount === 0}>
                  清空勾选
                </button>
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={apply}
                  disabled={selectedCount === 0}
                >
                  应用所选（{selectedCount}）
                </button>
              </div>
            </header>

            <nav className="label-tabs" aria-label="展签切换">
              {labelMatches.map((lm) => {
                const n = lm.matches.filter((m) => !m.blocked).length
                const s = lm.matches.filter((m) => selection.has(m.stableId)).length
                return (
                  <button
                    key={lm.label.id}
                    type="button"
                    className={'tab' + (activeLabelId === lm.label.id ? ' active' : '')}
                    onClick={() => setActiveLabelId(lm.label.id)}
                  >
                    {lm.label.title}
                    <span className="tab-count">
                      {s}/{n}
                    </span>
                  </button>
                )
              })}
            </nav>

            {labelMatches
              .filter((lm) => lm.label.id === activeLabelId)
              .map((lm) => (
                <LabelCard
                  key={lm.label.id}
                  label={lm.label}
                  matches={lm.matches}
                  rules={ruleSummaries}
                  statuses={ruleStatuses}
                  selection={selection}
                  jumpedMatchId={jump?.matchId}
                  jumpRuleId={jump?.ruleId}
                  jumpNonce={jump?.nonce}
                  onBodyChange={(id, body) => updateLabel(id, { body })}
                  onTitleChange={(id, title) => updateLabel(id, { title })}
                  onRemove={removeLabel}
                  onToggle={toggleSelect}
                  onSetAll={setSelectionFor}
                  onJumpRule={(ruleId) => jumpTo({ ruleId })}
                />
              ))}
          </section>

          <HistoryPanel history={data.history} onUndo={undo} onJump={jumpTo} />
        </div>
      </main>

      <footer className="footer">
        <p>
          内置示例包含：一个<b>不会命中</b>的规则（“大唐永徽”）、一对在同一批标记上同时匹配到<b>长短不同片段</b>的规则
          （单字 <code>【[?]】</code> 与贪婪 <code>【[*]】</code>，长片段会压住短片段，停用长规则即可放行短规则），以及重叠演示规则。
          规则与稿子自动保存在本浏览器 localStorage。
        </p>
      </footer>
    </div>
  )
}
