import { useCallback, useEffect, useMemo, useState } from 'react';
import type { ComponentType } from 'react';
import { useApp } from './store';
import type { TrendCanvasProps } from './TrendChart';
import {
  HistoryPanel,
  NotesPanel,
  ReadingCard,
  ReceiptsPanel,
  useClock,
} from './components';

// The ONLY reference to the chart module: a dynamic import. Vite emits it as a
// separate chunk that is requested exclusively when someone opens history, so
// the cold-open shell never pays for it.
const loadTrendCanvas = () => import('./TrendChart');

type TrendComponent = ComponentType<TrendCanvasProps>;

function useDeferredChart(needsChart: boolean): TrendComponent | null {
  const [Chart, setChart] = useState<TrendComponent | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!needsChart || Chart || failed) return;
    let cancelled = false;
    loadTrendCanvas()
      .then((mod) => {
        if (!cancelled) setChart(() => mod.TrendCanvas);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [needsChart, Chart, failed]);

  return Chart;
}

// The history route module is resolved lazily, but even if the operator closes
// the panel mid-download, the payload's stationId is checked in the reducer,
// so a cross-station payload can never land on the new station's slot.

export function App() {
  const {
    state,
    bootstrap,
    selectStation,
    loadReading,
    loadNotes,
    loadHistory,
    submitNote,
    resubmitNote,
    dispatch,
  } = useApp();
  const clock = useClock();

  useEffect(() => {
    void bootstrap();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const stations = state.bootstrap.stations;
  const currentStationId = state.currentStationId;
  const currentStation = useMemo(
    () => stations.find((s) => s.id === currentStationId) ?? null,
    [stations, currentStationId],
  );

  // Duty-note history belongs to the station on screen. Fetched whenever the
  // active station changes; the notes reducer refuses results whose station or
  // request key no longer matches, so a slow old response can never land in the
  // new station's list.
  useEffect(() => {
    if (currentStationId) void loadNotes(currentStationId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentStationId, state.stationEpoch]);

  const currentSlot = currentStationId ? state.histories[currentStationId] : undefined;
  const chartNeeded = currentSlot?.state === 'loading' || currentSlot?.state === 'ready';
  const Chart = useDeferredChart(chartNeeded);

  const draft = (currentStationId ? state.drafts[currentStationId] : null) ?? {
    text: '',
    author: '本机值班员',
  };

  const handleOpenHistory = useCallback(() => {
    if (!currentStationId) return;
    void loadHistory(currentStationId, false);
  }, [currentStationId, loadHistory]);

  const handleRetryHistory = useCallback(() => {
    if (!currentStationId) return;
    // Retry re-fetches only the station on screen; the reducer rejects payloads
    // whose stationId does not match the active slot.
    void loadHistory(currentStationId, true);
  }, [currentStationId, loadHistory]);

  const handleCloseHistory = useCallback(() => {
    if (!currentStationId) return;
    dispatch({ type: 'history/dismiss', stationId: currentStationId });
  }, [currentStationId, dispatch]);

  if (state.bootstrap.state === 'loading') {
    return (
      <main className="shell" data-test="app-loading">
        <p className="shell-loading">正在加载站点清单…</p>
      </main>
    );
  }

  if (state.bootstrap.state === 'error') {
    return (
      <main className="shell" data-test="app-error">
        <h1>设备巡检工作台</h1>
        <p className="inline-warn">站点清单加载失败：{state.bootstrap.error}</p>
        <button type="button" className="primary-button" onClick={() => void bootstrap()}>
          重新加载
        </button>
      </main>
    );
  }

  return (
    <main className="shell" data-test="app-ready">
      <header className="topbar">
        <div>
          <h1 className="app-title">设备巡检工作台</h1>
          <p className="app-sub">
            {new Date(clock).toLocaleString('zh-CN', { hour12: false })} · 本机值班终端 ·{' '}
            {stations.length} 个站点
          </p>
        </div>
        <div className="topbar-actions">
          <span className="sync-pill" data-test="sync-state">
            {state.receipts.some((r) => r.status === 'pending') ? '有记录正在提交…' : '值班记录已同步'}
          </span>
        </div>
      </header>

      <div className="layout">
        <aside className="station-rail" aria-label="站点清单">
          <p className="rail-title">站点清单</p>
          <ul className="station-list" data-test="station-list">
            {stations.map((station) => {
              const active = station.id === currentStationId;
              return (
                <li key={station.id}>
                  <button
                    type="button"
                    className={`station-item${active ? ' station-item-active' : ''}`}
                    aria-current={active ? 'true' : undefined}
                    data-test="station-item"
                    data-station={station.id}
                    data-active={active ? 'true' : 'false'}
                    onClick={() => void selectStation(station.id)}
                  >
                    <span className="station-name">{station.name}</span>
                    <span className="station-meta">
                      {station.area} · {station.line}
                    </span>
                    <span className="station-equipment">{station.equipment}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        </aside>

        {currentStation ? (
          <div className="main-column" data-test="main-column" data-station={currentStation.id}>
            <section className="station-head">
              <div>
                <h2 className="station-title" data-test="station-title">
                  {currentStation.name}
                </h2>
                <p className="station-subtitle">
                  {currentStation.area} · {currentStation.line} · {currentStation.equipment}
                </p>
              </div>
              <p className="station-metric">
                监测：{currentStation.metricName}（{currentStation.unit}） · 额定 {currentStation.nominal}
              </p>
            </section>

            <ReadingCard
              reading={state.reading.reading}
              error={state.reading.error}
              loading={state.reading.state === 'loading'}
              stationName={currentStation.name}
              onRetry={() => void loadReading(currentStation.id)}
            />

            <NotesPanel
              stationId={currentStation.id}
              stationName={currentStation.name}
              notes={state.notes.notes}
              notesState={state.notes.state}
              notesError={state.notes.error}
              draftText={draft.text}
              draftAuthor={draft.author}
              submitting={state.receipts.some(
                (r) => r.status === 'pending' && r.stationId === currentStation.id,
              )}
              onDraftChange={(field, value) =>
                dispatch({ type: 'draft/change', stationId: currentStation.id, field, value })
              }
              onSubmit={(text, author) => void submitNote(currentStation.id, text, author)}
              onRetryNotes={() => void loadNotes(currentStation.id)}
            />

            <HistoryPanel
              stationId={currentStation.id}
              stationName={currentStation.name}
              slot={currentSlot}
              onOpen={handleOpenHistory}
              onRetry={handleRetryHistory}
              onClose={handleCloseHistory}
              ChartComponent={Chart}
            />
          </div>
        ) : null}
      </div>

      <ReceiptsPanel
        receipts={state.receipts}
        onFocusStation={(stationId) => void selectStation(stationId)}
        onRetryReceipt={(receipt) => void resubmitNote(receipt)}
      />
    </main>
  );
}
