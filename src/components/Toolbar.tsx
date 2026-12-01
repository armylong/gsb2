import type { ColumnDef, SortState, StoredColumnConfigV3 } from '../lib/types';
import { CATEGORIES, HEADWORD_COLUMN } from '../lib/sampleData';

interface Props {
  category: string;
  sort: SortState | null;
  config: StoredColumnConfigV3;
  columns: ColumnDef[];
  visibleCount: number;
  onCategory: (c: string) => void;
  onSort: (s: SortState | null) => void;
  onConfigChange: (cfg: StoredColumnConfigV3) => void;
  onResetConfig: () => void;
  onLoadLegacy: () => void;
  onJumpRow: (seq: number) => void;
}

export function Toolbar({
  category,
  sort,
  config,
  columns,
  visibleCount,
  onCategory,
  onSort,
  onConfigChange,
  onResetConfig,
  onLoadLegacy,
  onJumpRow,
}: Props) {
  const move = (id: string, delta: number) => {
    const order = [...config.order];
    const i = order.indexOf(id);
    const j = i + delta;
    if (j < 0 || j >= order.length) return;
    [order[i], order[j]] = [order[j], order[i]];
    onConfigChange({ ...config, order });
  };

  const toggleHide = (id: string) => {
    const hidden = new Set(config.hidden);
    if (hidden.has(id)) hidden.delete(id);
    else hidden.add(id);
    const visibleTotal = config.order.length - hidden.size;
    onConfigChange({
      ...config,
      hidden: [...hidden],
      frozenCount: Math.min(config.frozenCount, Math.max(1, visibleTotal)),
    });
  };

  const setFrozen = (n: number) =>
    onConfigChange({ ...config, frozenCount: Math.max(1, Math.min(n, visibleCount)) });

  return (
    <div className="toolbar">
      <div className="toolbar-group">
        <label>
          类别筛选
          <select value={category} onChange={(e) => onCategory(e.target.value)}>
            <option value="全部">全部</option>
            {CATEGORIES.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
        </label>
        <label>
          排序
          <select
            value={sort ? `${sort.columnId}:${sort.direction}` : ''}
            onChange={(e) => {
              if (!e.target.value) return onSort(null);
              const [columnId, direction] = e.target.value.split(':');
              onSort({ columnId, direction: direction as 'asc' | 'desc' });
            }}
          >
            <option value="">不排序</option>
            <option value="headword:asc">词条 A→Z</option>
            <option value="headword:desc">词条 Z→A</option>
            {columns.map((c) => (
              <option key={c.id} value={`${c.id}:asc`}>
                {c.shortLabel} A→Z
              </option>
            ))}
          </select>
        </label>
        <label className="jump">
          跳转序号
          <input
            type="number"
            min={1}
            max={3000}
            defaultValue={2000}
            onKeyDown={(e) => {
              if (e.key === 'Enter') onJumpRow(Number((e.target as HTMLInputElement).value));
            }}
          />
          <button onClick={() => {
            const input = document.querySelector<HTMLInputElement>('.jump input');
            if (input) onJumpRow(Number(input.value));
          }}>
            跳转
          </button>
        </label>
      </div>

      <details className="column-panel">
        <summary>列配置(次序 / 隐藏 / 冻结) — 已显示 {visibleCount} / {columns.length + 1} 列</summary>
        <div className="panel-body">
          <div className="panel-actions">
            <span>冻结列数(含词条):</span>
            <button onClick={() => setFrozen(config.frozenCount - 1)} disabled={config.frozenCount <= 1}>
              −
            </button>
            <strong>{config.frozenCount}</strong>
            <button
              onClick={() => setFrozen(config.frozenCount + 1)}
              disabled={config.frozenCount >= visibleCount}
            >
              +
            </button>
            <span className="panel-hint">窄窗口下超出部分会临时解冻, 不会把滚动区挡没</span>
          </div>
          <table className="config-table">
            <thead>
              <tr>
                <th>次序</th>
                <th>列</th>
                <th>所属组</th>
                <th>显示</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td>—</td>
                <td>{HEADWORD_COLUMN.label}(恒冻)</td>
                <td>—</td>
                <td>✓</td>
                <td>不可隐藏/移动</td>
              </tr>
              {config.order.map((id, i) => {
                const def = columns.find((c) => c.id === id)!;
                const hidden = config.hidden.includes(id);
                const groupName =
                  def.groupId === 'g-dun' ? '敦煌系统' : def.groupId === 'g-ji' ? '辑佚系统' : '注疏系统';
                return (
                  <tr key={id} className={hidden ? 'is-hidden' : ''}>
                    <td>{i + 1}</td>
                    <td title={def.label}>{def.shortLabel}</td>
                    <td>{groupName}</td>
                    <td>
                      <input type="checkbox" checked={!hidden} onChange={() => toggleHide(id)} />
                    </td>
                    <td>
                      <button disabled={i === 0} onClick={() => move(id, -1)}>
                        ← 前移
                      </button>
                      <button disabled={i === config.order.length - 1} onClick={() => move(id, 1)}>
                        后移 →
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <div className="panel-actions">
            <button onClick={onResetConfig}>恢复默认列配置</button>
            <button onClick={onLoadLegacy} title="写入一份 schema v2 旧配置再刷新, 验证迁移">
              模拟载入 v2 旧配置
            </button>
          </div>
        </div>
      </details>
    </div>
  );
}
