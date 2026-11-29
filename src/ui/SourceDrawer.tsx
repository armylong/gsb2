import type { CardOutcome, DraftState, OccurrenceKey } from '../core/types';
import { reasonLabel, sourcePathLong } from '../core/format';
import { Badge, CardTile } from './components';
import { CheckIcon, LinkIcon, MinusIcon, XIcon } from './icons';

interface SourceDrawerProps {
  card: CardOutcome;
  compare: { a?: CardOutcome; b?: CardOutcome } | null;
  draft: DraftState;
  onToggleOccurrence: (key: OccurrenceKey) => void;
  onClose: () => void;
}

export function SourceDrawer({
  card,
  compare,
  draft,
  onToggleOccurrence,
  onClose,
}: SourceDrawerProps) {
  const inBoth = Boolean(compare?.a?.included && compare?.b?.included);
  const inAOnly = Boolean(compare?.a?.included && !compare?.b?.included);
  const inBOnly = Boolean(compare?.b?.included && !compare?.a?.included);
  return (
    <div className="drawer-layer" role="dialog" aria-modal="true" aria-label={`${card.card.title} 的来源`}>
      <button type="button" className="drawer-scrim" aria-label="关闭" onClick={onClose} />
      <aside className="drawer">
        <header className="drawer-head">
          <CardTile card={card.card} size={48} />
          <div className="drawer-title">
            <h3>{card.card.title}</h3>
            <p>
              {card.card.kind} · {card.sources.length} 处引用
              {card.shared && ' · 跨课程共享'}
            </p>
          </div>
          <button type="button" className="drawer-close" aria-label="关闭" onClick={onClose}>
            <XIcon />
          </button>
        </header>

        <div className="drawer-banner">
          {card.included ? (
            <>
              <CheckIcon /> 这张图会发出去，保留 {card.includedSources.length} 处来源
            </>
          ) : (
            <>
              <MinusIcon /> 这张图不会发出去：所有引用位置都未选中或被排除
            </>
          )}
        </div>

        {(inBoth || inAOnly || inBOnly) && (
          <div className="drawer-compare">
            <span className="drawer-compare-title">A / B 对比</span>
            <Badge tone={inAOnly ? 'warn' : inBoth ? 'good' : 'muted'}>
              草稿 A：{compare?.a?.included ? `发（${compare.a.includedSources.length} 处来源）` : '不发'}
            </Badge>
            <Badge tone={inBOnly ? 'warn' : inBoth ? 'good' : 'muted'}>
              草稿 B：{compare?.b?.included ? `发（${compare.b.includedSources.length} 处来源）` : '不发'}
            </Badge>
            {(inAOnly || inBOnly) && <small>两份草稿结论不同，点下方来源可单独调整当前草稿。</small>}
          </div>
        )}

        <div className="drawer-body">
          <h4>全部引用位置</h4>
          <ul className="source-list">
            {card.sources.map((source) => {
              const o = source.occurrence;
              const inA = compare?.a?.sources.find((s) => s.occurrence.key === o.key)?.included;
              const inB = compare?.b?.sources.find((s) => s.occurrence.key === o.key)?.included;
              return (
                <li key={o.key} className={`source ${source.included ? 'source-in' : 'source-out'}`}>
                  <div className="source-top">
                    <span className="source-icon">{source.included ? <CheckIcon /> : <MinusIcon />}</span>
                    <div className="source-info">
                      <span className="source-path">{sourcePathLong(o)}</span>
                      <span className="source-reason">{reasonLabel(source.reason)}</span>
                      <span className="source-tags">
                        {o.addedInVersion > 1 && <Badge tone="good">v{o.addedInVersion} 新增位置</Badge>}
                        {draft.sectionExclusions[o.sectionKey] && o.addedInVersion > 1 && (
                          <Badge tone="warn">新卡落在已排除小节</Badge>
                        )}
                        <Badge tone={source.included ? 'good' : 'muted'}>{source.included ? '计入发送' : '不计入'}</Badge>
                        {inA !== undefined && (
                          <Badge tone={inA ? 'info' : 'muted'}>A {inA ? '✓' : '—'}</Badge>
                        )}
                        {inB !== undefined && (
                          <Badge tone={inB ? 'info' : 'muted'}>B {inB ? '✓' : '—'}</Badge>
                        )}
                      </span>
                    </div>
                    <button
                      type="button"
                      className={`btn btn-mini ${source.included ? 'btn-warn' : 'btn-primary'}`}
                      onClick={() => onToggleOccurrence(o.key)}
                    >
                      {source.included ? '取消此处' : '加入此处'}
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
          <p className="drawer-tip">
            <LinkIcon /> 同一张图在多个位置出现时只发一次；只要还有一处保留，它就会出现在清单上。
            被整节排除的小节里的新卡也不会发。
            {card.sources.some((s) => s.reason.type === 'chapter-rule' && s.included) &&
              ' 这张图有一条来源来自整章规则，所以以后本章追加的新图会跟着发；只想固定现在这几张，就在另一门课里单独勾选它。'}
          </p>
        </div>
      </aside>
    </div>
  );
}
