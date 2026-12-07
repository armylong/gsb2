import { useWorkbench } from '../state/WorkbenchContext';
import type { Rule } from '../engine/types';
import {
  IconDown,
  IconPlus,
  IconTrash,
  IconUp,
  IconLock,
  IconList,
} from './icons';

const KIND_META: Record<Rule['kind'], { label: string; desc: string }> = {
  stripPrefix: { label: '删前缀', desc: '去掉主名开头的一段文字' },
  stripSuffix: { label: '删后缀', desc: '去掉扩展名前的一段尾部文字' },
  replace: { label: '替换文字', desc: '把一段文字替换成另一段' },
  number: { label: '按顺序补编号', desc: '按预览当前顺序插入序号' },
};

function NumberField({
  label,
  value,
  onChange,
  min,
  max,
  step = 1,
}: {
  label: string;
  value: number;
  onChange: (v: number) => void;
  min?: number;
  max?: number;
  step?: number;
}) {
  return (
    <label>
      <span className="field-label">{label}</span>
      <input
        className="input mono"
        type="number"
        value={Number.isFinite(value) ? value : 0}
        min={min}
        max={max}
        step={step}
        onChange={(e) => onChange(Number(e.target.value))}
      />
    </label>
  );
}

function RuleCard({ rule, index, total }: { rule: Rule; index: number; total: number }) {
  const { updateRule, removeRule, moveRule } = useWorkbench();
  const meta = KIND_META[rule.kind];

  return (
    <div className={`rule-card ${rule.enabled ? '' : 'disabled'}`}>
      <div className="rule-head">
        <span className="rule-order-no">{index + 1}</span>
        <span className="rule-kind-tag">{meta.label}</span>
        <div className="rule-actions">
          <button
            className="icon-btn"
            title="上移（规则按从上到下依次生效）"
            aria-label={`上移规则 ${meta.label}`}
            disabled={index === 0}
            onClick={() => moveRule(rule.id, -1)}
          >
            <IconUp width={15} height={15} />
          </button>
          <button
            className="icon-btn"
            title="下移"
            aria-label={`下移规则 ${meta.label}`}
            disabled={index === total - 1}
            onClick={() => moveRule(rule.id, 1)}
          >
            <IconDown width={15} height={15} />
          </button>
          <button
            className="icon-btn danger"
            title="删除这条规则"
            aria-label={`删除规则 ${meta.label}`}
            onClick={() => removeRule(rule.id)}
          >
            <IconTrash width={15} height={15} />
          </button>
          <button
            className={`switch ${rule.enabled ? 'on' : ''}`}
            role="switch"
            aria-checked={rule.enabled}
            aria-label={`启用/停用规则 ${meta.label}`}
            title={rule.enabled ? '点击停用' : '点击启用'}
            onClick={() => updateRule(rule.id, { enabled: !rule.enabled })}
          />
        </div>
      </div>

      <div className="rule-params">
        {(rule.kind === 'stripPrefix' || rule.kind === 'stripSuffix') && (
          <label>
            <span className="field-label">
              {rule.kind === 'stripPrefix' ? '要删除的前缀文本' : '要删除的后缀文本（扩展名之前）'}
            </span>
            <input
              className="input mono"
              placeholder={rule.kind === 'stripPrefix' ? '例如 IMG_' : '例如 _草稿'}
              value={rule.text}
              onChange={(e) => updateRule(rule.id, { text: e.target.value })}
            />
          </label>
        )}

        {rule.kind === 'replace' && (
          <>
            <div className="rule-grid-2">
              <label>
                <span className="field-label">查找</span>
                <input
                  className="input mono"
                  placeholder="old"
                  value={rule.find}
                  onChange={(e) => updateRule(rule.id, { find: e.target.value })}
                />
              </label>
              <label>
                <span className="field-label">替换为</span>
                <input
                  className="input mono"
                  placeholder="new"
                  value={rule.replacement}
                  onChange={(e) => updateRule(rule.id, { replacement: e.target.value })}
                />
              </label>
            </div>
            <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12.5, color: 'var(--ink-2)' }}>
              <input
                type="checkbox"
                checked={rule.caseSensitive}
                onChange={(e) => updateRule(rule.id, { caseSensitive: e.target.checked })}
                style={{ width: 15, height: 15, accentColor: 'var(--primary)' }}
              />
              替换时区分大小写（不勾选则忽略大小写）
            </label>
          </>
        )}

        {rule.kind === 'number' && (
          <>
            <div className="rule-grid-3">
              <NumberField label="起始号" value={rule.start} onChange={(v) => updateRule(rule.id, { start: v })} min={0} />
              <NumberField label="步长" value={rule.step} onChange={(v) => updateRule(rule.id, { step: v })} min={1} />
              <NumberField label="补零位数" value={rule.pad} onChange={(v) => updateRule(rule.id, { pad: Math.max(0, v) })} min={0} max={8} />
            </div>
            <div className="rule-grid-2">
              <label>
                <span className="field-label">编号位置</span>
                <select
                  className="select"
                  value={rule.placement}
                  onChange={(e) => updateRule(rule.id, { placement: e.target.value })}
                >
                  <option value="suffix">加在主名后面</option>
                  <option value="prefix">加在主名前面</option>
                </select>
              </label>
              <label>
                <span className="field-label">连接符</span>
                <input
                  className="input mono"
                  value={rule.separator}
                  onChange={(e) => updateRule(rule.id, { separator: e.target.value })}
                />
              </label>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

export function RulesPanel() {
  const { rules, addRule, keepExtension, setKeepExtension, selectedCount, resetAllOverrides } = useWorkbench();

  return (
    <section className="panel" aria-label="改名规则">
      <div className="panel-head">
        <span className="panel-title">
          <span className="title-ico">
            <IconList width={17} height={17} />
          </span>
          改名规则
        </span>
        <div className="panel-head-actions">
          <button className="btn btn-xs btn-ghost" onClick={resetAllOverrides} title="清空所有手工目标名，全部恢复规则结果">
            全部恢复规则名
          </button>
        </div>
      </div>

      <div className="panel-body">
        <div className="rules-intro">
          已选 <b style={{ color: 'var(--primary)' }}>{selectedCount}</b> 项。规则按
          <b> 从上到下 </b>
          顺序依次作用于文件名；用 ↑↓ 调整顺序后，右侧预览立即重新计算并标出编号变化。
        </div>

        {rules.length === 0 && (
          <div className="rules-empty">
            还没有规则。
            <br />
            从下方添加「删前缀 / 删后缀 / 替换 / 补编号」。
          </div>
        )}

        {rules.map((rule, i) => (
          <RuleCard key={rule.id} rule={rule} index={i} total={rules.length} />
        ))}

        <div className="rule-add-row">
          <button className="btn" onClick={() => addRule('stripPrefix')}>
            <IconPlus width={14} height={14} /> 删前缀
          </button>
          <button className="btn" onClick={() => addRule('stripSuffix')}>
            <IconPlus width={14} height={14} /> 删后缀
          </button>
          <button className="btn" onClick={() => addRule('replace')}>
            <IconPlus width={14} height={14} /> 替换文字
          </button>
          <button className="btn" onClick={() => addRule('number')}>
            <IconPlus width={14} height={14} /> 按顺序补编号
          </button>
        </div>

        <label className="keep-ext-row" style={{ cursor: 'pointer' }}>
          <IconLock width={17} height={17} />
          <span>
            扩展名保持原样（默认）
            <small>规则只作用于主名，.png / .jpg 等扩展名不会被改动；手工改名可覆盖完整目标名。</small>
          </span>
          <input
            type="checkbox"
            checked={keepExtension}
            onChange={(e) => setKeepExtension(e.target.checked)}
            style={{ marginLeft: 'auto', width: 17, height: 17, accentColor: 'var(--teal)', flex: '0 0 auto' }}
          />
        </label>
      </div>
    </section>
  );
}
