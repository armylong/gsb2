import { useMemo } from 'react';
import { iconSets, partRegistry } from '../icons';

interface MissingPartsControlProps {
  removedPartIds: ReadonlySet<string>;
  onToggle: (partId: string) => void;
  onReset: () => void;
}

/** 缺料模拟：勾选即把该部件从「可用库」中移除，列出受影响的图标 */
export function MissingPartsControl({ removedPartIds, onToggle, onReset }: MissingPartsControlProps) {
  const dependents = useMemo(() => {
    const map = new Map<string, string[]>();
    for (const set of Object.values(iconSets)) {
      for (const icon of set.icons) {
        for (const layer of icon.layers) {
          const list = map.get(layer.partId) ?? [];
          list.push(`${set.id}/${icon.name}`);
          map.set(layer.partId, list);
        }
      }
    }
    return map;
  }, []);

  return (
    <section className="missing-panel" aria-labelledby="missing-heading">
      <h3 id="missing-heading">缺料模拟（部件库开关）</h3>
      <p className="panel-desc">
        勾选一个部件等于把它从部件库删除：依赖它的 layer 出现虚线缺料标记并在清单里报「引用失效」；
        不依赖它的图标照常出样。导出与复检同样生效。
      </p>
      <div className="missing-actions">
        <button type="button" className="link-btn" onClick={onReset} disabled={removedPartIds.size === 0}>
          恢复全部部件
        </button>
        <span className="hint-text">已移除 {removedPartIds.size} 个</span>
      </div>
      <ul className="part-list">
        {Object.values(partRegistry).map((part) => {
          const removed = removedPartIds.has(part.id);
          return (
            <li key={part.id} className={removed ? 'part-removed' : ''}>
              <label className="part-line">
                <input
                  type="checkbox"
                  checked={!removed}
                  onChange={() => onToggle(part.id)}
                  aria-label={`${removed ? '恢复' : '删除'}部件 ${part.id}`}
                />
                <code>{part.id}</code>
                <span className="part-note">{part.note}</span>
                <span className="part-deps" title="依赖该部件的图标">
                  用于：{[...new Set(dependents.get(part.id) ?? [])].join('、') || '（暂无引用）'}
                </span>
              </label>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
