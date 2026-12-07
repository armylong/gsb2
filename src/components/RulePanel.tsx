import type { Rule } from '../state/types'
import type { RuleStatus } from '../state/useReplacer'
import { WILDCARDS } from '../engine/compile'

interface Props {
  rules: Rule[]
  statuses: Record<string, RuleStatus>
  jumpRuleId?: string
  jumpNonce?: number
  onUpdate: (id: string, patch: Partial<Rule>) => void
  onAdd: () => string
  onRemove: (id: string) => void
  onMove: (id: string, delta: -1 | 1) => void
}

export function RulePanel({
  rules,
  statuses,
  jumpRuleId,
  jumpNonce,
  onUpdate,
  onAdd,
  onRemove,
  onMove,
}: Props) {
  return (
    <section className="panel" aria-label="规则列表">
      <header className="panel-head">
        <h2>替换规则</h2>
        <button type="button" className="btn" onClick={onAdd}>
          ＋ 新规则
        </button>
      </header>

      <div className="syntax-help">
        <p className="syntax-title">查找语法（处理顺序：规则自上而下 → 同位置靠左 → 同起点长片段优先）</p>
        <ul>
          <li>
            <code>?</code> 任意一个字符；<code>*</code> 任意长度片段（含空，贪婪：尽量吃长）；
            <code>+</code> 至少一个字符的片段（同样贪婪）
          </li>
          <li>
            <code>[ ]</code> 圈出片段，替换文案用 <code>$1</code>、<code>$2</code> 引用，
            <code>$0</code> 表示整段命中，<code>$$</code> 表示普通美元符
          </li>
          <li>
            <code>\</code> 转义：<code>\*</code> 只查星号本身；或勾选“通配符按普通字符查找”
          </li>
        </ul>
      </div>

      <ol className="rule-list">
        {rules.map((rule, idx) => {
          const status = statuses[rule.id]
          const jumped = jumpRuleId === rule.id
          return (
            <li
              key={rule.id}
              className={
                'rule-card' +
                (jumped ? ' jump-flash' : '') +
                (!rule.enabled ? ' is-off' : '')
              }
              data-jump-nonce={jumped ? jumpNonce : undefined}
            >
              <div className="rule-row">
                <span className="rule-order">#{idx + 1}</span>
                <input
                  className="input rule-name"
                  value={rule.name}
                  onChange={(e) => onUpdate(rule.id, { name: e.target.value })}
                  aria-label="规则名称"
                />
                <div className="rule-actions">
                  <button
                    type="button"
                    className="btn btn-mini"
                    disabled={idx === 0}
                    onClick={() => onMove(rule.id, -1)}
                    title="上移（提高处理优先级）"
                  >
                    ↑
                  </button>
                  <button
                    type="button"
                    className="btn btn-mini"
                    disabled={idx === rules.length - 1}
                    onClick={() => onMove(rule.id, 1)}
                    title="下移"
                  >
                    ↓
                  </button>
                  <label className="mini-check" title="启用/停用（停用后不参与匹配）">
                    <input
                      type="checkbox"
                      checked={rule.enabled}
                      onChange={(e) => onUpdate(rule.id, { enabled: e.target.checked })}
                    />
                    启用
                  </label>
                  <button
                    type="button"
                    className="btn btn-mini btn-danger"
                    onClick={() => onRemove(rule.id)}
                  >
                    删除
                  </button>
                </div>
              </div>

              <div className="field">
                <label htmlFor={`find-${rule.id}`}>查找</label>
                <input
                  id={`find-${rule.id}`}
                  className={'input' + (status?.findError ? ' has-error' : '')}
                  value={rule.find}
                  placeholder="例如：旧称呼：[*]（先生"
                  onChange={(e) => onUpdate(rule.id, { find: e.target.value })}
                />
                {status?.findError && (
                  <ErrorLine message={status.findError.message} index={status.findError.index} value={rule.find} />
                )}
              </div>

              <div className="field">
                <label htmlFor={`repl-${rule.id}`}>替换为</label>
                <input
                  id={`repl-${rule.id}`}
                  className={'input' + (status?.replaceError ? ' has-error' : '')}
                  value={rule.replace}
                  placeholder="例如：展品说明：$1（老师"
                  onChange={(e) => onUpdate(rule.id, { replace: e.target.value })}
                />
                {status?.replaceError && (
                  <ErrorLine message={status.replaceError.message} index={status.replaceError.index} value={rule.replace} />
                )}
              </div>

              <label className="mini-check literal-check">
                <input
                  type="checkbox"
                  checked={rule.literalsOnly}
                  onChange={(e) => onUpdate(rule.id, { literalsOnly: e.target.checked })}
                />
                通配符按普通字符查找（
                {Object.keys(WILDCARDS)
                  .map((c) => c)
                  .join(' ')}
                不再特殊）
              </label>
            </li>
          )
        })}
      </ol>
    </section>
  )
}

function ErrorLine({ message, index, value }: { message: string; index: number; value: string }) {
  return (
    <div className="error-line" role="alert">
      <span className="error-msg">✕ {message}</span>
      {index >= 0 && (
        <span className="error-pos" aria-label={`错误位于第 ${index + 1} 个字符`}>
          <span className="error-ruler">
            {' '.repeat(index)}
            <span className="error-caret">↑</span>
          </span>
          <code className="error-value">
            {value.slice(0, index)}
            <mark>{value[index] ?? ' '}</mark>
            {value.slice(index + 1)}
          </code>
        </span>
      )}
    </div>
  )
}
