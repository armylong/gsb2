import { EQUIPMENTS } from '../data/fixtures';
import { useDocState, view } from '../store/docStore';

export function Catalog() {
  const state = useDocState();
  return (
    <aside className="panel catalog">
      <h2>目录</h2>
      <ul>
        {EQUIPMENTS.map((eq) => {
          const entry = state.entries[eq.id];
          const active = state.currentId === eq.id;
          return (
            <li key={eq.id}>
              <button
                className={`catalog-item ${active ? 'active' : ''}`}
                onClick={() => view(eq.id)}
              >
                <span className="catalog-name">
                  {entry?.pinned && <span title="课堂常用">★ </span>}
                  {eq.name}
                </span>
                <span className="catalog-badges">
                  {entry ? (
                    <>
                      <span className="badge">看 v{entry.shown.version}</span>
                      {entry.latest.version > entry.shown.version && (
                        <span className="badge warn">新 v{entry.latest.version}</span>
                      )}
                    </>
                  ) : (
                    <span className="badge dim">未缓存</span>
                  )}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
      <p className="hint">点开任意器材即触发一次"先看旧稿、后台检查"。本地最多留 4 份，全部点开就会看到换出。</p>
    </aside>
  );
}
