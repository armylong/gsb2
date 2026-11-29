import { useMemo, useState } from 'react';
import type { CardId, CardOutcome, DraftState } from '../core/types';
import type { IndexedTextbook } from '../core/data';
import { cardRetention } from '../core/selection';
import { reasonLabel, retentionDescription, retentionLabel, sourcePath } from '../core/format';
import { Badge, CardTile, EmptyState } from './components';
import { LinkIcon, SparkIcon, XIcon } from './icons';

interface MaterialListProps {
  cards: CardOutcome[];
  indexed: IndexedTextbook;
  draft: DraftState;
  draftName: string;
  onOpenCard: (cardId: CardId) => void;
  onRemoveCard: (cardId: CardId) => void;
}

type Filter = 'all' | 'shared' | 'new';

export function MaterialList({ cards, indexed, draft, draftName, onOpenCard, onRemoveCard }: MaterialListProps) {
  const [filter, setFilter] = useState<Filter>('all');
  const sharedCount = cards.filter((card) => card.shared).length;
  const newCount = cards.filter((card) => card.addedInVersion > 1).length;
  const visible = useMemo(() => {
    if (filter === 'shared') return cards.filter((card) => card.shared);
    if (filter === 'new') return cards.filter((card) => card.addedInVersion > 1);
    return cards;
  }, [cards, filter]);

  return (
    <div className="material-panel">
      <div className="list-head">
        <div>
          <h2>要发送的图清单</h2>
          <span className="column-sub">{draftName} · 每张唯一卡片只出现一次</span>
        </div>
        <div className="list-totals">
          <span className="big-number">{cards.length}</span>
          <span className="big-caption">
            张图
            <small>
              共享 {sharedCount} · 新版新增 {newCount}
            </small>
          </span>
        </div>
      </div>

      <div className="filter-row" role="group" aria-label="清单筛选">
        <button type="button" className={`seg ${filter === 'all' ? 'seg-on' : ''}`} onClick={() => setFilter('all')}>
          全部 {cards.length}
        </button>
        <button
          type="button"
          className={`seg ${filter === 'shared' ? 'seg-on' : ''}`}
          onClick={() => setFilter('shared')}
        >
          跨课共享 {sharedCount}
        </button>
        <button type="button" className={`seg ${filter === 'new' ? 'seg-on' : ''}`} onClick={() => setFilter('new')}>
          新版新增 {newCount}
        </button>
      </div>

      {visible.length === 0 ? (
        <EmptyState
          title={cards.length === 0 ? '还没有选中任何图' : '这个筛选下没有图'}
          hint={cards.length === 0 ? '在左侧勾一个章节，或点开小节里的卡片' : '切换上方筛选查看完整清单'}
        />
      ) : (
        <ol className="material-list">
          {visible.map((card, index) => {
            const following = cardRetention(card, indexed, draft) === 'follow';
            const blockedBySection = card.includedSources.some(
              (s) => s.reason.type === 'chapter-rule' && draft.sectionExclusions[s.occurrence.sectionKey],
            );
            const firstSource = card.includedSources[0];
            return (
              <li key={card.card.id} className="material-item">
                <div className="material-row">
                  <button
                    type="button"
                    className="material-open"
                    onClick={() => onOpenCard(card.card.id)}
                    title="点击查看这张图的全部引用位置"
                  >
                    <span className="material-index">{index + 1}</span>
                    <CardTile card={card.card} size={42} />
                    <span className="material-body">
                      <span className="material-title-line">
                        <span className="material-title">{card.card.title}</span>
                        <Badge tone="neutral">{card.card.kind}</Badge>
                        {card.shared && (
                          <Badge tone="info">
                            <LinkIcon /> {card.sources.length} 处引用
                          </Badge>
                        )}
                        {card.addedInVersion > 1 && (
                          <Badge tone="good">
                            <SparkIcon /> 新版新增
                          </Badge>
                        )}
                      </span>
                      <span className="material-source">{sourcePath(firstSource.occurrence)}</span>
                      {card.includedSources.length > 1 && (
                        <span className="material-more">
                          保留 {card.includedSources.length} 处来源：{' '}
                          {card.includedSources
                            .slice(1)
                            .map((s) => s.occurrence.courseShort + ' ' + s.occurrence.sectionTitle)
                            .join('、')}
                        </span>
                      )}
                      {card.excludedSources.length > 0 && (
                        <span className="material-excluded">
                          另有 {card.excludedSources.length} 处引用未采用：
                          {card.excludedSources
                            .slice(0, 3)
                            .map((s) => `${s.occurrence.courseShort} ${s.occurrence.sectionTitle}（${reasonLabel(s.reason)}）`)
                            .join('；')}
                          {card.excludedSources.length > 3 ? '…' : ''}
                        </span>
                      )}
                    </span>
                  </button>
                  <span className="material-tail">
                    <span
                      className={`retention-tag retention-${following ? 'follow' : 'fixed'}`}
                      title={retentionDescription(following ? 'follow' : 'fixed', blockedBySection)}
                    >
                      {retentionLabel(following ? 'follow' : 'fixed')}
                      <small>{following ? '新增会跟发' : '新增不跟发'}</small>
                    </span>
                    <button
                      type="button"
                      className="material-remove"
                      aria-label={`从清单移除 ${card.card.title}`}
                      title="从清单移除这张图（所有引用位置一起移除，可撤回）"
                      onClick={() => onRemoveCard(card.card.id)}
                    >
                      <XIcon />
                    </button>
                  </span>
                </div>
              </li>
            );
          })}
        </ol>
      )}
      <div className="list-footnote">
        清单只统计实际会发的图；一张图在多处被引用，只保留一条记录，点开可看每一处的来源与取舍原因。
      </div>
    </div>
  );
}
