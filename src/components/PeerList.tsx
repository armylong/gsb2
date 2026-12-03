import type { Snapshot } from '../types';

interface Props {
  snap: Snapshot;
}

export function PeerList({ snap }: Props) {
  const all = [
    {
      tabId: snap.tabId,
      name: `${snap.tabName}（本窗口）`,
      letter: snap.letter,
      seenAt: Date.now(),
      crashed: snap.crashed,
      currentDoc: snap.currentDocId,
    },
    ...snap.peers,
  ];

  return (
    <div className="card">
      <h2>在线窗口（{all.length}）</h2>
      {all.map((p) => (
        <div key={p.tabId} className={`peer ${p.crashed ? 'crashed' : ''}`}>
          <span className="dot" />
          <strong>
            {p.letter}. {p.name}
          </strong>
          {p.crashed && <span className="badge crashed">连接中断</span>}
          <span className="muted" style={{ marginLeft: 'auto', fontSize: 12 }}>
            {snap.docs.find((d) => d.id === p.currentDoc)?.name ?? '未选择提纲'}
          </span>
        </div>
      ))}
      <p className="muted" style={{ fontSize: 12.5, marginTop: 8 }}>
        窗口之间通过浏览器本地存储共享状态；心跳每 1 秒续租，超过租约时长即视为掉线。
      </p>
    </div>
  );
}
