import { EQUIPMENT_NAMES } from '../data/fixtures';
import { useEquipmentDoc } from '../hooks/useEquipmentDoc';
import { applyUpdate, revalidate, useDocState } from '../store/docStore';
import { fmtTime } from '../util';

export function DocView({ id }: { id: string }) {
  const { entry, online, updateAvailable } = useEquipmentDoc(id);
  const state = useDocState();
  const evicted = !entry && state.evictions.some((e) => e.id === id);
  const name = EQUIPMENT_NAMES[id] ?? id;

  if (!entry) {
    return (
      <section className="panel docview">
        <h2>{name} · 读数定义</h2>
        <div className="placeholder">
          {online ? (
            <p>正在载入…</p>
          ) : (
            <>
              <p className="placeholder-title">离线，且本机没有这份说明的留存</p>
              <p>
                这份说明从未在联网时打开过，本地没有可显示的底稿。恢复网络后打开一次，之后离线也能看。
              </p>
            </>
          )}
          {evicted && (
            <div className="evicted-note">
              <p>这份说明此前因本地条数超限被换出（见右侧换出日志）。</p>
              <button disabled={!online} onClick={() => revalidate(id)}>
                重新载入
              </button>
            </div>
          )}
        </div>
      </section>
    );
  }

  return (
    <section className="panel docview">
      <div className="docview-head">
        <h2>{name} · 读数定义</h2>
        <div className="docview-meta">
          <span className="badge">正在看 v{entry.shown.version}</span>
          <span className="badge dim">缓存最新 v{entry.latest.version}</span>
          <span className="badge dim">检查于 {fmtTime(entry.checkedAt)}</span>
          {entry.inflight && <span className="badge info">正在检查更新…</span>}
          {!online && <span className="badge warn">离线中 · 显示本地留存</span>}
        </div>
      </div>

      {updateAvailable && (
        <div className="update-banner">
          <span>
            新稿 v{entry.latest.version} 已到（你正在读 v{entry.shown.version}）。旧稿继续可读，是否切换由你决定。
          </span>
          <button onClick={() => applyUpdate(id)}>换到新稿</button>
        </div>
      )}

      <p className="doc-body">{entry.shown.body}</p>
      <p className="doc-note">版本说明：{entry.shown.note}</p>

      <div className="docview-actions">
        <button disabled={!online || entry.inflight} onClick={() => revalidate(id)}>
          手动再检查一次
        </button>
      </div>
    </section>
  );
}
