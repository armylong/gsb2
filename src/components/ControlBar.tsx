import { BATCHES, SCENARIOS } from '../data';
import type { BatchId } from '../data';
import { useGallery } from '../context';
import type { ScenarioId } from '../context';

interface Props {
  onScenarioChange: (id: ScenarioId) => void;
  onBatchChange: (id: BatchId) => void;
  onConcurrencyChange: (n: number) => void;
  onDataSaverChange: (on: boolean) => void;
  onResetRun: () => void;
  onRefreshManifest: () => void;
  pendingRenames: boolean;
}

export function ControlBar(props: Props) {
  const { scenarioId, batchId, concurrency, dataSaver } = useGallery();

  return (
    <section className="control-bar" aria-label="加载模拟控制">
      <div className="control-group">
        <span className="control-label">延迟剧本</span>
        {SCENARIOS.map((s) => (
          <button
            key={s.id}
            type="button"
            className={`pill ${scenarioId === s.id ? 'pill-active' : ''}`}
            onClick={() => props.onScenarioChange(s.id as ScenarioId)}
            title={s.description}
          >
            {s.label}
          </button>
        ))}
      </div>

      <div className="control-group">
        <span className="control-label">批次</span>
        {BATCHES.map((b) => (
          <button
            key={b.id}
            type="button"
            className={`pill ${batchId === b.id ? 'pill-active' : ''}`}
            onClick={() => props.onBatchChange(b.id)}
          >
            {b.label}
          </button>
        ))}
      </div>

      <div className="control-group">
        <label className="control-label" htmlFor="concurrency">
          同时加载上限
        </label>
        <input
          id="concurrency"
          type="range"
          min={1}
          max={8}
          step={1}
          value={concurrency}
          onChange={(e) => props.onConcurrencyChange(Number(e.target.value))}
        />
        <span className="range-value">{concurrency} 张</span>
      </div>

      <div className="control-group">
        <label className="switch">
          <input type="checkbox" checked={dataSaver} onChange={(e) => props.onDataSaverChange(e.target.checked)} />
          <span>省流模式（只低清）</span>
        </label>
      </div>

      <div className="control-group">
        <button
          type="button"
          className="pill pill-info"
          onClick={props.onRefreshManifest}
          disabled={!props.pendingRenames}
          title={props.pendingRenames ? '把改名条目的资源清单切到新资源名（卡片编号不变）' : '当前批次没有待生效的改名条目'}
        >
          刷新资源目录（改名生效）
        </button>
      </div>

      <div className="control-group">
        <button type="button" className="pill pill-warn" onClick={props.onResetRun}>
          对照模式：清缓存重跑
        </button>
      </div>
    </section>
  );
}
