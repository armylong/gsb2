import { useState } from 'react';
import type { Scenario } from '../state/scenario';

interface Props {
  scenarios: Scenario[];
  activeId: string;
  onSelect: (id: string) => void;
  onAdd: () => void;
  onRename: (id: string, name: string) => void;
  onRemove: (id: string) => void;
  onReset: () => void;
}

export function ScenarioBar({ scenarios, activeId, onSelect, onAdd, onRename, onRemove, onReset }: Props) {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draft, setDraft] = useState('');

  return (
    <div className="panel">
      <div className="scenario-bar" data-testid="scenario-bar">
        <strong style={{ marginRight: 4 }}>试填方案</strong>
        {scenarios.map((sc) => (
          <span
            key={sc.id}
            className={`scenario-tab ${sc.id === activeId ? 'active' : ''}`}
            data-testid={`scenario-tab-${sc.id}`}
          >
            {editingId === sc.id ? (
              <input
                className="rename-input"
                autoFocus
                value={draft}
                data-testid={`rename-input-${sc.id}`}
                onChange={(e) => setDraft(e.target.value)}
                onBlur={() => {
                  onRename(sc.id, draft.trim() || sc.name);
                  setEditingId(null);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    onRename(sc.id, draft.trim() || sc.name);
                    setEditingId(null);
                  }
                }}
              />
            ) : (
              <button
                style={{ border: 'none', background: 'transparent', padding: 0 }}
                onClick={() => onSelect(sc.id)}
                onDoubleClick={() => {
                  setEditingId(sc.id);
                  setDraft(sc.name);
                }}
                title="单击切换，双击重命名"
                data-testid={`scenario-name-${sc.id}`}
              >
                {sc.name}
              </button>
            )}
            <button
              className="ghost-danger"
              style={{ padding: '0 6px', fontSize: 12 }}
              data-testid={`remove-scenario-${sc.id}`}
              onClick={() => onRemove(sc.id)}
              title="删除方案"
            >
              ✕
            </button>
          </span>
        ))}
        <button className="primary" onClick={onAdd} data-testid="add-scenario">
          ＋ 新建方案
        </button>
        <button onClick={onReset} data-testid="reset-scenario">
          重置当前方案
        </button>
        <span className="scenario-meta">自动保存到浏览器 localStorage，关页再开可接着比</span>
      </div>
    </div>
  );
}
