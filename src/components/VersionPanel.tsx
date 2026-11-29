// 版本面板：A/B 两版规则，可把另一版的某条规则拷到当前版试
import type { Doc, VersionKey } from '../kerning/types'

export function VersionPanel({
  doc,
  onSwitch,
  onCopyGroup,
  onCopyPair,
}: {
  doc: Doc
  onSwitch: (v: VersionKey) => void
  onCopyGroup: (ruleId: string) => void
  onCopyPair: (ruleId: string) => void
}) {
  const other: VersionKey = doc.activeVersion === 'A' ? 'B' : 'A'
  const orules = doc.versions[other].rules
  const gname = (id: string, side: 'left' | 'right') =>
    (side === 'left' ? orules.leftGroups : orules.rightGroups).find((g) => g.id === id)?.name ?? '?'

  return (
    <div className="panel">
      <h3>规则版本</h3>
      <div className="row">
        {(['A', 'B'] as const).map((v) => (
          <button
            key={v}
            className={doc.activeVersion === v ? 'tab active' : 'tab'}
            onClick={() => onSwitch(v)}
          >
            版本 {v}
            {doc.activeVersion === v ? '（当前）' : ''}
          </button>
        ))}
      </div>
      <h4>版本 {other} 的规则（可拷到当前版试）</h4>
      <ul className="rule-list">
        {orules.groupRules.map((r) => (
          <li key={r.id}>
            组规则「{gname(r.leftGroupId, 'left')} → {gname(r.rightGroupId, 'right')}」= {r.value}
            <button onClick={() => onCopyGroup(r.id)}>拷入</button>
          </li>
        ))}
        {orules.pairOverrides.map((o) => (
          <li key={o.id}>
            单独 {o.left}·{o.right} = {o.value}
            <button onClick={() => onCopyPair(o.id)}>拷入</button>
          </li>
        ))}
        {orules.groupRules.length === 0 && orules.pairOverrides.length === 0 && (
          <li className="hint">（版本 {other} 暂无规则）</li>
        )}
      </ul>
      <div className="hint">拷入组规则时，若当前版没有同名分组会一并补上；撤回可整体恢复。</div>
    </div>
  )
}
