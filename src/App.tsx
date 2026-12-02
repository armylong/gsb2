import { useMemo, useState } from 'react';
import { BATCHES, GROUPS, buildCatalog } from './data';
import type { BatchId } from './data';
import { MockNetwork } from './mock/network';
import { LoadManager } from './loadManager';
import { GalleryContext } from './context';
import type { ScenarioId } from './context';
import { ControlBar } from './components/ControlBar';
import { StatsBar } from './components/StatsBar';
import { EventLog } from './components/EventLog';
import { GroupSection } from './components/GroupSection';
import { DetailModal } from './components/DetailModal';

export default function App() {
  const [scenarioId, setScenarioId] = useState<ScenarioId>('deterministic');
  const [batchId, setBatchIdState] = useState<BatchId>('b1');
  const [concurrency, setConcurrencyState] = useState(3);
  const [dataSaver, setDataSaverState] = useState(false);
  const [activeGroup, setActiveGroup] = useState(GROUPS[0].id);
  const [detailCardId, setDetailCardId] = useState<string | null>(null);
  const [runId, setRunId] = useState(0);
  const [manifestVersion, setManifestVersion] = useState(0);

  // network / manager 只创建一次，批次、剧本通过方法切换
  const { network, manager } = useMemo(() => {
    const net = new MockNetwork({
      scenarioId: 'deterministic',
      batchId: 'b1',
      catalog: buildCatalog('b1'),
    });
    const mgr = new LoadManager(net);
    return { network: net, manager: mgr };
  }, []);

  const handleScenario = (id: ScenarioId) => {
    setScenarioId(id);
    network.setScenario(id);
  };

  const handleBatch = (id: BatchId) => {
    if (id === batchId) return;
    // 换批次：上一批的在途 / 排队请求全部取消，详情关闭，卡片编号不变但内容更新
    manager.releaseAllForBatch(`切换批次到「${BATCHES.find((b) => b.id === id)?.label}」：上一批请求全部取消`);
    network.setBatch(id, buildCatalog(id));
    setBatchIdState(id);
    setDetailCardId(null);
    setManifestVersion((v) => v + 1);
  };

  const handleConcurrency = (n: number) => {
    setConcurrencyState(n);
    manager.setConcurrency(n);
  };

  const handleDataSaver = (on: boolean) => {
    setDataSaverState(on);
    manager.setDataSaver(on);
  };

  const handleResetRun = () => {
    // 对照模式：缓存、失败计数、改名清单全部回到初始状态，重新完整跑一遍
    manager.releaseAllForBatch('对照模式重跑：上一轮请求全部取消');
    manager.clearCacheAndReset(buildCatalog(batchId));
    setRunId((v) => v + 1);
    setManifestVersion((v) => v + 1);
  };

  const handleRefreshManifest = () => {
    const changed = manager.refreshManifest();
    if (changed.length > 0) {
      setManifestVersion((v) => v + 1);
    }
  };

  const visibleGroups = GROUPS.filter((g) => g.id === activeGroup);

  return (
    <GalleryContext.Provider
      value={{
        manager,
        network,
        batchId,
        scenarioId,
        concurrency,
        dataSaver,
        runId,
        manifestVersion,
        detailCardId,
        openDetail: setDetailCardId,
        closeDetail: () => setDetailCardId(null),
      }}
    >
      <div className="app-shell">
        <header className="page-header">
          <h1>样片浏览页 · 慢网加载演示</h1>
          <p className="page-desc">
            程序生成的带编号图片，低清样片先行、高清排队；滚动、切分组、省流与重试都可以观察到请求的保留、排队与取消原因。
          </p>
        </header>

        <ControlBar
          onScenarioChange={handleScenario}
          onBatchChange={handleBatch}
          onConcurrencyChange={handleConcurrency}
          onDataSaverChange={handleDataSaver}
          onResetRun={handleResetRun}
          onRefreshManifest={handleRefreshManifest}
          pendingRenames={manager.hasPendingRenames()}
        />

        <nav className="group-tabs" aria-label="分组切换">
          {GROUPS.map((g) => (
            <button
              key={g.id}
              type="button"
              className={`group-tab ${activeGroup === g.id ? 'group-tab-active' : ''}`}
              onClick={() => setActiveGroup(g.id)}
              aria-pressed={activeGroup === g.id}
            >
              {g.label}
              <span className="group-tab-count">{g.cards.length}</span>
            </button>
          ))}
        </nav>

        <StatsBar />

        <main className="page-main">
          <div className="gallery-column">
            {visibleGroups.map((g) => (
              <GroupSection key={`${g.id}-${batchId}-${runId}`} group={g} />
            ))}
          </div>
          <EventLog />
        </main>

        {detailCardId && <DetailModal cardId={detailCardId} onClose={() => setDetailCardId(null)} />}
      </div>
    </GalleryContext.Provider>
  );
}
