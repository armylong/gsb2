import { useWorkspace } from '../workspace';
import { ROLE_KEYS } from '../lib/model';
import { cx, SourceDot } from './ui';

export const STEPS = [
  { label: '载入与原文', sub: '分隔符 / 换行 / 空行可见' },
  { label: '列对应', sub: '按实际列位映射' },
  { label: '读法与核对', sub: '空值 · 真零 · 看不懂' },
  { label: '合并与冲突', sub: '同键异值逐组裁决' },
  { label: '预览与导出', sub: '有效行 + 未收入清单' },
] as const;

export function StepRail() {
  const { step, reachedStep, goStep, merge } = useWorkspace();
  const conflictsResolved = merge.conflicts.length === 0 || merge.resolvedCount === merge.conflicts.length;

  // 对勾表示「已经走到过这一步」；冲突步在全部裁决后也视为完成
  const doneFlags = STEPS.map((_, i) => reachedStep > i || (i === 3 && conflictsResolved));

  return (
    <nav className="step-rail" aria-label="导入步骤">
      {STEPS.map((s, i) => {
        const active = step === i;
        const done = doneFlags[i];
        return (
          <button
            key={s.label}
            type="button"
            className={cx('step-item', active && 'active', done && !active && 'done')}
            onClick={() => goStep(i)}
            aria-current={active ? 'step' : undefined}
          >
            <span className="step-num">{done && !active ? '✓' : i + 1}</span>
            <span>
              <span className="step-label" style={{ display: 'block' }}>{s.label}</span>
              <span className="step-sub">{s.sub}</span>
            </span>
          </button>
        );
      })}
    </nav>
  );
}

export function SourceSwitcher() {
  const { activeSource, setActiveSource, sources } = useWorkspace();
  return (
    <div className="source-switcher" role="tablist" aria-label="选择当前样稿">
      {(['A', 'B'] as const).map((id) => {
        const s = sources[id];
        const complete = s.rawText !== '' && ROLE_KEYS.every((r) => s.mapping[r] !== null);
        return (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={activeSource === id}
            className={cx('seg-btn', activeSource === id && 'active')}
            onClick={() => setActiveSource(id)}
          >
            <SourceDot loaded={s.rawText !== ''} complete={complete} />
            稿 {id} · {id === 'A' ? '样稿甲' : '样稿乙'}
          </button>
        );
      })}
    </div>
  );
}

export function ToastHost() {
  const { toast } = useWorkspace();
  if (!toast) return null;
  return (
    <div className="toast-host" aria-live="polite">
      <div key={toast.id} className={cx('toast', toast.tone === 'success' && 'tone-success', toast.tone === 'warn' && 'tone-warn')}>
        <span>{toast.tone === 'success' ? '✓' : toast.tone === 'warn' ? '!' : 'ℹ'}</span>
        <span>{toast.text}</span>
      </div>
    </div>
  );
}
