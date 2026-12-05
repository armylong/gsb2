import type { ConflictFix, ConflictItem } from '../engine/types'
import { Button } from './ui'
import { WarningIcon } from './icons'

const KIND_META: Record<ConflictItem['kind'], { title: string; tone: string }> = {
  'missing-member': { title: '约定缺人', tone: 'conflict--red' },
  'fixed-overlap': { title: '一人占了两组', tone: 'conflict--red' },
  'must-sep': { title: '约定互相打架', tone: 'conflict--amber' },
  infeasible: { title: '排不出来', tone: 'conflict--amber' },
}

export function ConflictPanel({
  conflicts,
  onFix,
}: {
  conflicts: ConflictItem[]
  onFix: (fix: ConflictFix) => void
}) {
  if (conflicts.length === 0) return null
  return (
    <div className="conflict-panel" data-testid="conflict-panel" aria-live="polite">
      <div className="conflict-panel__head">
        <WarningIcon width={18} height={18} />
        <h3>有约定无法同时满足，需要处理</h3>
      </div>
      {conflicts.map((c, ci) => {
        const meta = KIND_META[c.kind]
        return (
          <article key={`${c.kind}-${ci}-${c.title}`} className={`conflict-card ${meta.tone}`} data-testid={`conflict-${ci}`}>
            <h4 className="conflict-card__title">{c.title}</h4>
            <p className="conflict-card__detail">{c.detail}</p>
            <div className="conflict-card__fixes">
              {c.fixes.map((fix, fi) => (
                <Button
                  key={`${fix.action}-${fix.targetId}-${fi}`}
                  variant={ci === 0 && fi === 0 ? 'primary' : 'default'}
                  size="sm"
                  onClick={() => onFix(fix)}
                  testId={`conflict-fix-${fix.action}-${fix.targetId}`}
                >
                  {fix.label}
                </Button>
              ))}
            </div>
          </article>
        )
      })}
    </div>
  )
}
