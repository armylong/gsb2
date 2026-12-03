import type { Snapshot } from '../types';

interface Props {
  snap: Snapshot;
}

export function StatusStrip({ snap }: Props) {
  const doc = snap.docs.find((d) => d.id === snap.currentDocId);
  if (!doc) return null;

  const pct =
    snap.role === 'waiter' && snap.leaseRemainingMs !== null
      ? (snap.leaseRemainingMs / snap.leaseMs) * 100
      : 100;
  const barClass = pct < 25 ? 'danger' : pct < 55 ? 'warn' : '';
  const seconds = snap.leaseRemainingMs !== null ? (snap.leaseRemainingMs / 1000).toFixed(1) : null;

  return (
    <div className="status-strip">
      {snap.role === 'holder' ? (
        <>
          <span className="badge holder">本窗口持有执笔权</span>
          <span className="muted">
            从正式版本 <strong>v{snap.baseVersion}</strong> 开始写
          </span>
          {snap.draftSaved && <span className="draft-flag">本页有未确认草稿（已自动留存）</span>}
          <span className="muted" style={{ marginLeft: 'auto' }}>
            心跳续租中 · 租约 {snap.leaseMs / 1000}s
          </span>
        </>
      ) : snap.role === 'waiter' ? (
        <>
          <span className="badge waiter">等候中</span>
          <span className="muted">
            执笔方：<strong>{snap.holderName}</strong>
          </span>
          {seconds !== null && (
            <>
              <div className={`lease-bar ${barClass}`}>
                <div style={{ width: `${pct}%` }} />
              </div>
              <span className="muted mono">对方租约 {seconds}s</span>
            </>
          )}
          {snap.draftSaved && <span className="draft-flag">本窗口留有未确认草稿</span>}
          <span className="muted" style={{ marginLeft: 'auto' }}>
            当前阅读：正式版本 v{doc.version}
          </span>
        </>
      ) : (
        <>
          <span className="badge idle">执笔位空闲</span>
          <span className="muted">
            正式版本 <strong>v{doc.version}</strong>（{doc.updatedBy} 最后保存）
          </span>
          {snap.draftSaved && <span className="draft-flag">本窗口留有未确认草稿</span>}
        </>
      )}
    </div>
  );
}
