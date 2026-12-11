import { useEffect, useMemo, useRef, useState } from 'react';
import { STATUS_LABEL } from '../shared/types';
import type { Reading, ReadingStatus } from './api';

export function StatusChip({ status }: { status: ReadingStatus }) {
  return (
    <span className={`status-chip status-${status}`} data-test="status-chip" data-status={status}>
      <span className="status-dot" aria-hidden="true" />
      {STATUS_LABEL[status]}
    </span>
  );
}

export function ReadingCard(props: {
  reading: Reading | null;
  error: string | null;
  loading: boolean;
  stationName: string;
  onRetry: () => void;
}) {
  const { reading, error, loading, stationName, onRetry } = props;
  return (
    <section className="card reading-card" data-test="reading-card" aria-label="当前读数">
      <header className="card-head">
        <div>
          <p className="card-kicker">当前读数</p>
          <h2 className="card-title">{reading?.metricName ?? '实时指标'}</h2>
        </div>
        <div className="card-head-actions">
          {reading ? (
            <button
              type="button"
              className="ghost-button"
              onClick={onRetry}
              disabled={loading}
              data-test="reading-refresh"
            >
              {loading ? '刷新中…' : '刷新读数'}
            </button>
          ) : null}
          {reading ? <StatusChip status={reading.status} /> : null}
        </div>
      </header>

      {reading ? (
        <>
          <div className="reading-hero">
            <span className="reading-value" data-test="reading-value">
              {reading.value.toFixed(2)}
            </span>
            <span className="reading-unit" data-test="reading-unit">
              {reading.unit}
            </span>
          </div>
          <dl className="reading-meta">
            <div>
              <dt>采样时间</dt>
              <dd data-test="reading-sampled">
                {new Date(reading.sampledAt).toLocaleTimeString('zh-CN', { hour12: false })}
              </dd>
            </div>
            <div>
              <dt>预警 / 临界</dt>
              <dd>
                {reading.warning.toFixed(2)} / {reading.critical.toFixed(2)} {reading.unit}
              </dd>
            </div>
          </dl>
        </>
      ) : (
        <div className="reading-empty" data-test="reading-empty">
          <p>{loading ? `正在读取${stationName}的当前读数…` : '当前读数暂不可用'}</p>
          {!loading ? (
            <button type="button" className="ghost-button" onClick={onRetry} data-test="reading-retry">
              重新读取
            </button>
          ) : null}
        </div>
      )}
      {error ? (
        <p className="inline-warn" role="status" data-test="reading-warning">
          读数服务暂不可用：{error}。值班记录仍可正常录入。
        </p>
      ) : null}
    </section>
  );
}

export function NotesPanel(props: {
  stationId: string;
  stationName: string;
  notes: import('./api').DutyNote[];
  notesState: 'loading' | 'ready' | 'error';
  notesError: string | null;
  draftText: string;
  draftAuthor: string;
  submitting: boolean;
  onDraftChange: (field: 'text' | 'author', value: string) => void;
  onSubmit: (text: string, author: string) => void;
  onRetryNotes: () => void;
}) {
  const {
    stationId,
    stationName,
    notes,
    notesState,
    notesError,
    draftText,
    draftAuthor,
    submitting,
    onDraftChange,
    onSubmit,
    onRetryNotes,
  } = props;
  const [localError, setLocalError] = useState<string | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  const trimmed = draftText.trim();
  const canSubmit = trimmed.length > 0 && trimmed.length <= 500 && !submitting;

  function submit() {
    if (trimmed.length === 0) {
      setLocalError('请先填写值班记录内容');
      textareaRef.current?.focus();
      return;
    }
    if (trimmed.length > 500) {
      setLocalError('值班记录不能超过 500 字');
      return;
    }
    setLocalError(null);
    onSubmit(trimmed, draftAuthor.trim() || '本机值班员');
  }

  return (
    <section className="card notes-card" data-test="notes-card" aria-label="值班记录">
      <header className="card-head">
        <div>
          <p className="card-kicker">值班记录</p>
          <h2 className="card-title">{stationName}</h2>
        </div>
        {notesState === 'loading' ? <span className="muted-note">加载中…</span> : null}
      </header>

      {notesError ? (
        <p className="inline-warn" role="status" data-test="notes-warning">
          历史值班记录暂不可用：{notesError}。新记录仍可照常提交。
          <button type="button" className="link-button" onClick={onRetryNotes} data-test="notes-retry">
            重新加载
          </button>
        </p>
      ) : null}

      <ul className="notes-list" data-test="notes-list">
        {notes.length === 0 ? (
          <li className="notes-empty" data-test="notes-empty">
            {notesState === 'loading' ? '正在加载历史记录…' : '该站点暂无值班记录，可在下方录入。'}
          </li>
        ) : (
          notes.map((note) => (
            <li key={note.id} className="note-item" data-test="note-item">
              <div className="note-meta">
                <span className="note-author">{note.author}</span>
                <time dateTime={new Date(note.createdAt).toISOString()}>
                  {new Date(note.createdAt).toLocaleString('zh-CN', { hour12: false })}
                </time>
                {note.source === 'local' ? <span className="note-tag">本机提交</span> : null}
              </div>
              <p className="note-text">{note.text}</p>
            </li>
          ))
        )}
      </ul>

      <form
        className="note-form"
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        <label className="field">
          <span className="field-label">记录内容</span>
          <textarea
            ref={textareaRef}
            data-test="note-text"
            value={draftText}
            onChange={(event) => {
              setLocalError(null);
              onDraftChange('text', event.currentTarget.value);
            }}
            rows={3}
            maxLength={600}
            placeholder={`记录${stationName}的巡检情况（≤500 字）`}
            aria-invalid={localError ? true : undefined}
            aria-describedby={localError ? 'note-local-error' : undefined}
          />
        </label>
        <div className="note-form-row">
          <label className="field field-inline">
            <span className="field-label">记录人</span>
            <input
              type="text"
              data-test="note-author"
              value={draftAuthor}
              maxLength={40}
              onChange={(event) => onDraftChange('author', event.currentTarget.value)}
            />
          </label>
          <div className="note-form-actions">
            <span className="char-count" data-test="note-count">
              {trimmed.length} / 500
            </span>
            <button type="submit" className="primary-button" disabled={!canSubmit} data-test="note-submit">
              {submitting ? '提交中…' : '提交记录'}
            </button>
          </div>
        </div>
        {localError ? (
          <p className="inline-error" id="note-local-error" role="alert" data-test="note-local-error">
            {localError}
          </p>
        ) : null}
      </form>

      <p className="sr-only" data-test={`notes-for-${stationId}`}>
        {stationName}
      </p>
    </section>
  );
}

export function ReceiptsPanel(props: {
  receipts: import('./store').Receipt[];
  onFocusStation: (stationId: string) => void;
  onRetryReceipt: (receipt: import('./store').Receipt) => void;
}) {
  const { receipts, onFocusStation, onRetryReceipt } = props;
  if (receipts.length === 0) return null;
  return (
    <section className="receipts" data-test="receipts" aria-label="提交回执">
      {receipts.map((receipt) => (
        <div
          key={receipt.requestId}
          className={`receipt receipt-${receipt.status}`}
          data-test="receipt"
          data-status={receipt.status}
          data-station={receipt.stationId}
        >
          <span className="receipt-status" aria-hidden="true">
            {receipt.status === 'pending' ? '…' : receipt.status === 'confirmed' ? '✓' : '!'}
          </span>
          <div className="receipt-body">
            <p className="receipt-line">
              {receipt.status === 'pending'
                ? `正在提交到「${receipt.stationName}」…`
                : receipt.status === 'confirmed'
                  ? `已记录到「${receipt.stationName}」`
                  : `提交「${receipt.stationName}」失败`}
            </p>
            <p className="receipt-text">{receipt.text}</p>
            <p className="receipt-meta">
              {receipt.author} · {new Date(receipt.submittedAt).toLocaleTimeString('zh-CN', { hour12: false })}
              {receipt.status !== 'pending' ? (
                <button
                  type="button"
                  className="link-button"
                  onClick={() => onFocusStation(receipt.stationId)}
                >
                  查看站点
                </button>
              ) : null}
            </p>
            {receipt.error ? <p className="receipt-error">{receipt.error}</p> : null}
            {receipt.status === 'failed' ? (
              <button
                type="button"
                className="link-button"
                onClick={() => onRetryReceipt(receipt)}
              >
                重试提交
              </button>
            ) : null}
          </div>
        </div>
      ))}
    </section>
  );
}

export function HistoryPanel(props: {
  stationId: string;
  stationName: string;
  slot: import('./store').HistorySlot | undefined;
  onOpen: () => void;
  onRetry: () => void;
  onClose: () => void;
  ChartComponent: React.ComponentType<{
    values: readonly number[];
    from: number;
    stepMs: number;
    decimals: number;
    unit: string;
    warning: number;
    critical: number;
    nominal: number;
    stationName: string;
    metricName: string;
  }> | null;
}) {
  const { stationId, stationName, slot, onOpen, onRetry, onClose, ChartComponent } = props;
  const state = slot?.state ?? 'idle';

  const summary = useMemo(() => {
    if (!slot?.payload) return null;
    const payload = slot.payload;
    return {
      count: payload.count,
      from: payload.from,
      fingerprint: payload.fingerprint,
    };
  }, [slot?.payload]);

  return (
    <section className="card history-card" data-test="history-card" aria-label="历史趋势">
      <header className="card-head">
        <div>
          <p className="card-kicker">历史详情</p>
          <h2 className="card-title">{stationName} · 历史趋势</h2>
          <p className="card-sub">约 4 万条 1 分钟采样，仅在打开时加载</p>
        </div>
        {state === 'ready' || state === 'loading' ? (
          <button type="button" className="ghost-button" onClick={onClose} data-test="history-close">
            {state === 'loading' ? '取消加载' : '收起'}
          </button>
        ) : null}
      </header>

      {state === 'idle' ? (
        <div className="history-cta" data-test="history-cta">
          <p>
            趋势数据体量较大（约 {Math.round(40_000).toLocaleString('zh-CN')} 个采样），按需下载，不会随首页一起加载。
          </p>
          <button type="button" className="primary-button" onClick={onOpen} data-test="history-open">
            打开 {stationName} 历史详情
          </button>
        </div>
      ) : null}

      {state === 'loading' ? (
        <div className="history-loading" data-test="history-loading">
          <p>正在加载 {stationName} 的历史趋势…</p>
          <p className="muted-note">值班记录不受影响，可继续录入。</p>
        </div>
      ) : null}

      {state === 'error' ? (
        <div className="history-error" data-test="history-error">
          <p className="inline-warn" role="status">
            历史数据暂不可用{slot?.error ? `：${slot.error}` : ''}。当前读数与值班记录照常可用。
          </p>
          {slot?.payload && ChartComponent ? (
            <p className="muted-note">下方仍展示上一次成功加载的数据，重新加载后再更新。</p>
          ) : null}
          <button type="button" className="ghost-button" onClick={onRetry} data-test="history-retry">
            重新加载
          </button>
        </div>
      ) : null}

      {state === 'ready' && !ChartComponent ? (
        <p className="muted-note" data-test="history-chart-loading">
          历史数据已就绪，正在准备图表模块…
        </p>
      ) : null}

      {state === 'ready' && slot?.payload && ChartComponent ? (
        <>
          {slot.retrying ? <p className="muted-note">正在重新加载…</p> : null}
          <ChartComponent
            values={slot.payload.values}
            from={slot.payload.from}
            stepMs={slot.payload.stepMs}
            decimals={slot.payload.decimals}
            unit={slot.payload.unit}
            warning={slot.payload.warning}
            critical={slot.payload.critical}
            nominal={slot.payload.nominal}
            stationName={stationName}
            metricName={slot.payload.metricName}
          />
        </>
      ) : null}

      {summary ? (
        <p className="history-foot" data-test="history-foot">
          数据指纹 <code>{summary.fingerprint}</code> · 起点{' '}
          {new Date(summary.from).toLocaleString('zh-CN', { hour12: false })} · {summary.count.toLocaleString('zh-CN')} 点
        </p>
      ) : null}

      <span className="sr-only" data-test={`history-for-${stationId}`}>
        {state}
      </span>
    </section>
  );
}

/** Keeps a running clock independent of data: the status strip always shows wall time. */
export function useClock(intervalMs = 30_000) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), intervalMs);
    return () => window.clearInterval(id);
  }, [intervalMs]);
  return now;
}
