import { useState } from 'react';
import type { Snapshot } from '../types';
import { engine } from '../useEngine';

interface Props {
  snap: Snapshot;
}

export function TopBar({ snap }: Props) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(snap.tabName);

  const roleBadge = snap.crashed ? (
    <span className="badge crashed">● 模拟已关闭</span>
  ) : snap.role === 'holder' ? (
    <span className="badge holder">● 执笔中</span>
  ) : snap.role === 'waiter' ? (
    <span className="badge waiter">● 等候中 · {snap.holderName ?? '—'}</span>
  ) : (
    <span className="badge idle">● 空闲可读</span>
  );

  return (
    <div className="topbar">
      <div className="identity">
        <h1>课件提纲 · 双窗口执笔演练</h1>
        {roleBadge}
      </div>
      <div className="row">
        {editing ? (
          <input
            autoFocus
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                engine.rename(draft);
                setEditing(false);
              }
              if (e.key === 'Escape') {
                setDraft(snap.tabName);
                setEditing(false);
              }
            }}
          />
        ) : (
          <button className="ghost" onClick={() => { setDraft(snap.tabName); setEditing(true); }}>
            本窗口：{snap.tabName} ✎
          </button>
        )}
        <button onClick={() => engine.openInNewTab()}>在新标签页打开同一份</button>
        <button
          className="danger"
          onClick={() => {
            if (window.confirm('将清空全部提纲、锁、草稿与日志，并刷新本窗口。确定从头重置演练吗？')) {
              engine.resetAll();
            }
          }}
        >
          从头重置演练
        </button>
      </div>
    </div>
  );
}
