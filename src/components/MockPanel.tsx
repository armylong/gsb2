import { useEffect, useState } from 'react'
import { DEFAULT_BEHAVIOR, getMockBehavior, resetFailureMemory, setMockBehavior } from '../mockApi'
import type { LogEntry, MockBehavior } from '../types'

interface MockPanelProps {
  logs: LogEntry[]
  droppedCount: number
  querySeq: number
  /** 外部直接改了模拟行为时，用它触发面板重新读取配置 */
  nonce: number
}

const STATUS_LABEL: Record<LogEntry['status'], string> = {
  pending: '进行中',
  success: '成功',
  error: '失败',
  dropped: '已丢弃',
}

export function MockPanel({ logs, droppedCount, querySeq, nonce }: MockPanelProps) {
  const [behavior, setBehaviorState] = useState<MockBehavior>(() => getMockBehavior())

  useEffect(() => {
    setBehaviorState(getMockBehavior())
  }, [nonce])

  const update = (patch: Partial<MockBehavior>) => {
    const next = { ...behavior, ...patch }
    setBehaviorState(next)
    setMockBehavior(next)
  }

  const togglePage = (key: 'slowPages' | 'flakyPages' | 'alwaysFailPages', page: number) => {
    const list = behavior[key]
    update({ [key]: list.includes(page) ? list.filter((p) => p !== page) : [...list, page].sort() })
  }

  return (
    <section className="mock-panel" aria-label="模拟请求控制台">
      <header className="stash-head">
        <h3>本地模拟请求控制台</h3>
        <button
          type="button"
          className="link-btn"
          onClick={() => {
            setBehaviorState({ ...DEFAULT_BEHAVIOR })
            setMockBehavior({ ...DEFAULT_BEHAVIOR })
            resetFailureMemory()
          }}
        >
          恢复默认
        </button>
      </header>
      <p className="stash-hint">
        全部请求都在浏览器本地用 setTimeout 模拟。默认第 2 页变慢、第 3 页首次失败、响应乱序返回，
        用来演示旧结果不会盖掉新条件。
      </p>

      <div className="mock-controls">
        <label className="mock-control">
          基础延迟
          <input
            type="number"
            min={0}
            step={50}
            value={behavior.baseDelayMs}
            onChange={(e) => update({ baseDelayMs: Number(e.target.value) })}
          />
          ms
        </label>
        <label className="mock-control">
          慢页倍率
          <input
            type="number"
            min={1}
            step={1}
            value={behavior.slowFactor}
            onChange={(e) => update({ slowFactor: Number(e.target.value) })}
          />
          ×
        </label>
        <label className="mock-control mock-switch">
          <input
            type="checkbox"
            checked={behavior.outOfOrder}
            onChange={(e) => update({ outOfOrder: e.target.checked })}
          />
          允许响应乱序回来（请求逆序）
        </label>
      </div>

      <div className="mock-page-grid">
        {[1, 2, 3, 4].map((page) => (
          <div className="mock-page-cell" key={page}>
            <span className="mock-page-name">第 {page} 页</span>
            <label>
              <input type="checkbox" checked={behavior.slowPages.includes(page)} onChange={() => togglePage('slowPages', page)} />
              变慢
            </label>
            <label>
              <input type="checkbox" checked={behavior.flakyPages.includes(page)} onChange={() => togglePage('flakyPages', page)} />
              首次失败
            </label>
            <label>
              <input
                type="checkbox"
                checked={behavior.alwaysFailPages.includes(page)}
                onChange={() => togglePage('alwaysFailPages', page)}
              />
              一直失败
            </label>
          </div>
        ))}
      </div>
      <button type="button" className="link-btn" onClick={resetFailureMemory}>
        重置「首次失败」记忆（让 flaky 页再失败一次）
      </button>

      <div className="log-summary">
        <span>当前查询序号 #{querySeq}</span>
        <span className={droppedCount > 0 ? 'dropped-count dropped-active' : 'dropped-count'}>
          已丢弃过期响应 {droppedCount} 次
        </span>
      </div>

      <div className="log-box" role="log" aria-label="请求日志">
        {logs.length === 0 && <p className="empty-hint">还没有请求记录。</p>}
        {logs.map((log, i) => (
          <div key={`${log.reqId}-${i}`} className={`log-line log-${log.status}`}>
            <span className="log-req">#{log.reqId}</span>
            <span className="log-seq">查询{log.querySeq}</span>
            <span className="log-page">第{log.page}页</span>
            <span className="log-status">{STATUS_LABEL[log.status]}</span>
            {log.reason && <span className="log-reason">{log.reason}</span>}
          </div>
        ))}
      </div>
    </section>
  )
}
