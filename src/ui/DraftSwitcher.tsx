import { useState } from 'react';

export type DraftId = 'A' | 'B';

interface DraftSwitcherProps {
  active: DraftId;
  buckets: Record<DraftId, string>;
  counts: Record<DraftId, number>;
  onSwitch: (draft: DraftId) => void;
  onRename: (draft: DraftId, name: string) => void;
}

export function DraftSwitcher({ active, buckets, counts, onSwitch, onRename }: DraftSwitcherProps) {
  const [editing, setEditing] = useState<DraftId | null>(null);
  const [value, setValue] = useState('');
  return (
    <div className="draft-switcher" role="tablist" aria-label="草稿">
      {(['A', 'B'] as DraftId[]).map((draft) => (
        <div key={draft} className={`draft-tab${active === draft ? ' draft-on' : ''}`}>
          <button
            type="button"
            role="tab"
            aria-selected={active === draft}
            className="draft-select"
            onClick={() => onSwitch(draft)}
            onDoubleClick={() => {
              setEditing(draft);
              setValue(buckets[draft]);
            }}
            title="单击切换，双击改名"
          >
            <span className="draft-letter">{draft}</span>
            {editing === draft ? (
              <input
                autoFocus
                className="draft-name-input"
                value={value}
                aria-label="草稿名称"
                onClick={(e) => e.stopPropagation()}
                onChange={(e) => setValue(e.target.value)}
                onBlur={() => {
                  onRename(draft, value.trim() || buckets[draft]);
                  setEditing(null);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    onRename(draft, value.trim() || buckets[draft]);
                    setEditing(null);
                  }
                  if (e.key === 'Escape') setEditing(null);
                }}
              />
            ) : (
              <span className="draft-name">{buckets[draft]}</span>
            )}
            <span className="draft-count">{counts[draft]} 张</span>
          </button>
        </div>
      ))}
    </div>
  );
}
