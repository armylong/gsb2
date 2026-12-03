import { useState } from 'react';
import type { Snapshot } from '../types';
import { engine } from '../useEngine';

interface Props {
  snap: Snapshot;
}

export function ActionPanel({ snap }: Props) {
  const [leaseInput, setLeaseInput] = useState(String(snap.leaseMs / 1000));
  const isHolder = snap.role === 'holder';
  const isWaiter = snap.role === 'waiter';
  const isIdle = snap.role === 'idle';
  const doc = snap.docs.find((d) => d.id === snap.currentDocId);
  const incoming = snap.requests.find((r) => r.fromTabId !== snap.tabId);
  const myRequest = snap.requests.find((r) => r.fromTabId === snap.tabId);
  const leaseExpired =
    isWaiter && snap.leaseRemainingMs !== null && snap.leaseRemainingMs <= 0;

  return (
    <div className="card">
      <h2>执笔与交接</h2>

      {/* 收到的交接申请 */}
      {incoming && (
        <div className="banner info">
          <strong>{incoming.fromName}</strong> 申请接手本提纲。申请不会抢占你的执笔位置，由你决定何时交接。
          <div className="banner-actions">
            <button className="primary" onClick={() => engine.grantWithSave()}>确认保存并交接</button>
            <button onClick={() => engine.grantKeepDraft()}>保留本页草稿并交接</button>
          </div>
        </div>
      )}

      {/* 我发出的申请 */}
      {myRequest && (
        <div className="banner info">
          已向执笔方发出交接申请，正在等待对方处理（申请不抢锁）。
          <div className="banner-actions">
            <button onClick={() => engine.cancelRequest()}>撤回申请</button>
          </div>
        </div>
      )}

      {/* 同时接手演练提示 */}
      {snap.contest && (
        <div className="banner warn">
          同时接手演练进行中：各窗口将在 <span className="contest-count">
            {Math.max(0, ((snap.contestFireAt ?? 0) - Date.now()) / 1000).toFixed(1)} 秒
          </span> 后同时抢锁，最终只有一个窗口能拿到执笔权。
        </div>
      )}

      <div className="action-group">
        <h3>当前可执行的动作</h3>
        <div className="row">
          {isHolder && (
            <>
              <button className="primary" onClick={() => engine.saveFormal('正式保存')}>正式保存</button>
              <button onClick={() => engine.grantKeepDraft()}>保留草稿并交接</button>
              <button onClick={() => engine.grantWithSave()}>确认保存并交接</button>
            </>
          )}
          {isWaiter && (
            <>
              <button onClick={() => engine.requestHandoff()} disabled={!!myRequest}>申请交接（不抢锁）</button>
              <button
                className="danger"
                disabled={!leaseExpired}
                onClick={() => engine.acquireLock('租约到期后强制接手')}
                title={leaseExpired ? '执笔方心跳已超时' : '需等对方租约到期'}
              >
                租约到期，接手
              </button>
            </>
          )}
          {isIdle && !snap.crashed && (
            <button className="primary" onClick={() => engine.acquireLock('执笔位空闲，直接取得')}>
              执笔位空闲，开始执笔
            </button>
          )}
          {snap.crashed && <button className="primary" onClick={() => engine.recover()}>恢复连接</button>}
        </div>
      </div>

      <div className="action-group">
        <h3>故障与并发演练</h3>
        <div className="row">
          {!snap.crashed ? (
            <button className="danger" onClick={() => engine.simulateCrash()}>模拟窗口突然关闭</button>
          ) : (
            <button className="primary" onClick={() => engine.recover()}>恢复连接</button>
          )}
          <button onClick={() => engine.armContest()} disabled={snap.crashed || !!snap.contest}>
            发起同时接手演练
          </button>
          <button
            onClick={() => engine.simulateDelayedSave()}
            disabled={snap.crashed || snap.delayedSaving || !doc}
            title="不经过锁、延迟 1.6 秒返回的旧保存，用来演示版本冲突被拒绝；抢锁输家也可以用它模拟迟到的写入"
          >
            {snap.delayedSaving ? '延迟保存返回中…' : '模拟延迟返回的旧保存'}
          </button>
          <button onClick={() => engine.saveAsPractice()} disabled={snap.crashed || !doc}>
            把本窗口草稿另存为练习副本
          </button>
        </div>
      </div>

      <div className="action-group">
        <h3>租约时长（模拟崩溃后多久可以被接手）</h3>
        <div className="row lease-input">
          <input
            type="number"
            min={3}
            max={30}
            value={leaseInput}
            onChange={(e) => setLeaseInput(e.target.value)}
          />
          <span className="muted">秒（3–30）</span>
          <button
            onClick={() => {
              const sec = Number(leaseInput);
              if (Number.isFinite(sec)) engine.setLease(sec * 1000);
            }}
          >
            应用
          </button>
        </div>
      </div>
    </div>
  );
}
