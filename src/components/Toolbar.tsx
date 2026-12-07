import type { SortKey } from '../types';
import { CATEGORIES } from '../data/generateCards';

interface ToolbarProps {
  enabledCategories: Set<string>;
  onToggleCategory: (id: string) => void;
  onAllCategories: () => void;
  sortKey: SortKey;
  onSortChange: (key: SortKey) => void;
  total: number;
  visibleCount: number;
}

const SORT_OPTIONS: { key: SortKey; label: string }[] = [
  { key: 'default', label: '默认顺序' },
  { key: 'title', label: '按标题' },
  { key: 'height', label: '按卡片高度' },
];

export function Toolbar({
  enabledCategories,
  onToggleCategory,
  onAllCategories,
  sortKey,
  onSortChange,
  total,
  visibleCount,
}: ToolbarProps) {
  return (
    <section className="toolbar" aria-label="筛选与排序">
      <div className="toolbar__row">
        <span className="toolbar__label">类别筛选</span>
        <div className="toolbar__chips" role="group" aria-label="按类别筛选">
          {CATEGORIES.map((c) => {
            const on = enabledCategories.has(c.id);
            return (
              <label key={c.id} className={`chip ${on ? 'chip--on' : 'chip--off'}`}>
                <input
                  type="checkbox"
                  checked={on}
                  onChange={() => onToggleCategory(c.id)}
                  aria-label={`筛选类别 ${c.label}`}
                />
                <span className="chip__dot" style={{ background: c.color }} />
                {c.label}
              </label>
            );
          })}
          <button type="button" className="chip chip--action" onClick={onAllCategories}>
            全选类别
          </button>
        </div>
      </div>
      <div className="toolbar__row">
        <span className="toolbar__label">排序</span>
        <div className="toolbar__seg" role="group" aria-label="排序方式">
          {SORT_OPTIONS.map((o) => (
            <button
              key={o.key}
              type="button"
              className={sortKey === o.key ? 'seg__btn seg__btn--on' : 'seg__btn'}
              onClick={() => onSortChange(o.key)}
            >
              {o.label}
            </button>
          ))}
        </div>
        <span className="toolbar__count">
          当前可见 <strong>{visibleCount}</strong> / {total}
        </span>
      </div>
    </section>
  );
}
