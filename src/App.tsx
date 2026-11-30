import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { AcceptanceStep, KeyAction, PracticeConfig, RunRecord } from './core/types';
import { BUILTIN_CONFIGS, buildSeededSteps } from './core/practiceConfigs';
import { PageRuntime } from './core/PageRuntime';
import { runAcceptance } from './core/runner';
import { downloadJson, storage } from './core/storage';
import { RuntimeContext } from './state/RuntimeContext';
import { PracticePage } from './components/PracticePage';
import { StepsPanel } from './components/StepsPanel';
import { RunPanel } from './components/RunPanel';
import { HistoryPanel } from './components/HistoryPanel';
import { ReplayPanel } from './components/ReplayPanel';

type TabKey = 'steps' | 'run' | 'replay' | 'history';

const TABS: Array<{ key: TabKey; label: string }> = [
  { key: 'steps', label: '步骤采集' },
  { key: 'run', label: '执行验收' },
  { key: 'replay', label: '焦点回放' },
  { key: 'history', label: '历史与对齐' },
];

const KEY_MAP: Record<string, KeyAction> = {
  Tab: 'Tab',
  Enter: 'Enter',
  ' ': 'Space',
  Spacebar: 'Space',
  Escape: 'Escape',
  ArrowUp: 'ArrowUp',
  ArrowDown: 'ArrowDown',
  F6: 'F6',
};

/**
 * 按运行记录把练习页重建到第 stepIndex 步执行后的状态：
 * 重置后依次重放该步之前与该步的动作，弹窗栈/移除/隐藏/焦点全部还原。
 */
function rebuildState(runtime: PageRuntime, steps: AcceptanceStep[], stepIndex: number): void {
  runtime.reset();
  for (let i = 0; i <= stepIndex; i += 1) {
    const step = steps[i];
    if (!step) break;
    runtime.setFocus(step.startControlId);
    runtime.executeAction(step.action);
  }
}

/** 订阅运行时的外壳：配置切换时整体重挂载，订阅自动指向新实例 */
function RuntimeShell({
  config,
  configs,
}: {
  config: PracticeConfig;
  configs: PracticeConfig[];
}) {
  const runtime = useMemo(() => new PageRuntime(config), [config]);
  useSyncExternalStore(runtime.subscribe, runtime.getSnapshot, runtime.getSnapshot);

  // 步骤：优先本地存档，首次使用内置配置时播种示例步骤
  const [stepsByConfig, setStepsByConfig] = useState<Record<string, AcceptanceStep[]>>(() => {
    const initial: Record<string, AcceptanceStep[]> = {};
    for (const c of BUILTIN_CONFIGS) {
      initial[c.id] = storage.loadSteps(c.id) ?? buildSeededSteps();
    }
    return initial;
  });
  const steps = stepsByConfig[config.id] ?? [];

  const [runsByConfig, setRunsByConfig] = useState<Record<string, RunRecord[]>>(() => {
    const initial: Record<string, RunRecord[]> = {};
    for (const c of BUILTIN_CONFIGS) {
      initial[c.id] = storage.loadRuns(c.id);
    }
    return initial;
  });
  const runs = runsByConfig[config.id] ?? [];
  const [latestRunId, setLatestRunId] = useState<string | null>(null);
  const latestRun = runs.find((r) => r.id === latestRunId) ?? null;
  const [tab, setTab] = useState<TabKey>('steps');

  // 持久化（刷新后仍可复核）
  useEffect(() => {
    storage.saveSteps(config.id, steps);
  }, [config.id, steps]);
  useEffect(() => {
    storage.saveRuns(config.id, runs);
  }, [config.id, runs]);

  const updateSteps = useCallback(
    (next: AcceptanceStep[]) => {
      setStepsByConfig((prev) => ({ ...prev, [config.id]: next }));
    },
    [config.id],
  );

  const handleRun = useCallback(
    (label?: string) => {
      const record = runAcceptance(config.id, steps, () => new PageRuntime(config), { label });
      setRunsByConfig((prev) => ({
        ...prev,
        [config.id]: [record, ...(prev[config.id] ?? [])],
      }));
      setLatestRunId(record.id);
      // 运行结束后把练习页也推进到最终状态，便于直接查看
      rebuildState(runtime, steps, record.stepRecords.length - 1);
    },
    [config, steps, runtime],
  );

  const replayFromLatest = useCallback(
    (stepIndex: number) => {
      if (!latestRun) return;
      rebuildState(runtime, steps, stepIndex);
    },
    [latestRun, runtime, steps],
  );

  const replayFromHistory = useCallback(
    (runId: string, stepIndex: number) => {
      const target = runs.find((r) => r.id === runId);
      if (!target) return;
      setLatestRunId(runId);
      // 留在回放标签页：左侧练习页实时重建到该步状态，便于连续点击不同节点
      rebuildState(runtime, steps, stepIndex);
    },
    [runs, runtime, steps],
  );

  const deleteRun = useCallback(
    (runId: string) => {
      setRunsByConfig((prev) => ({
        ...prev,
        [config.id]: (prev[config.id] ?? []).filter((r) => r.id !== runId),
      }));
      if (latestRunId === runId) setLatestRunId(null);
    },
    [config.id, latestRunId],
  );

  // 练习页物理键盘支持：Tab/F6 等默认行为拦截后交给运行时
  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      let action: KeyAction | undefined;
      if (e.key === 'Tab') {
        action = e.shiftKey ? 'Shift+Tab' : 'Tab';
      } else if (e.key === 'F6') {
        action = e.shiftKey ? 'Shift+F6' : 'F6';
      } else {
        action = KEY_MAP[e.key];
      }
      if (!action) return;
      e.preventDefault();
      runtime.executeAction(action);
    },
    [runtime],
  );

  const exportSteps = () => {
    downloadJson(`${config.id}-steps.json`, { kind: 'acceptance-steps', configId: config.id, steps });
  };

  const exportFlawedBundle = () => {
    // 交接包跨配置收集所有有偏离的记录，保证缺陷练习页的问题记录一定可导出
    const allRuns = Object.values(runsByConfig).flat();
    const problematic = allRuns.filter((r) => !r.passed);
    downloadJson(`${config.id}-handoff.json`, {
      kind: 'acceptance-handoff',
      exportedAt: new Date().toISOString(),
      config,
      steps,
      problematicRuns: problematic,
    });
  };

  return (
    <RuntimeContext.Provider value={runtime}>
      <div className="app" onKeyDown={handleKeyDown}>
        <header className="topbar">
          <h1>键盘操作验收工作台</h1>
          <div className="topbar__controls">
            <label className="form-row form-row--inline">
              <span>练习页</span>
              <select
                aria-label="选择练习页配置"
                value={config.id}
                onChange={(e) => {
                  // 配置切换由父组件负责，这里仅派发自定义事件
                  window.dispatchEvent(new CustomEvent('kb:switch-config', { detail: e.target.value }));
                }}
              >
                {configs.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </label>
            <button type="button" className="btn" onClick={exportSteps}>
              导出步骤
            </button>
            <button type="button" className="btn" onClick={exportFlawedBundle}>
              导出问题交接包
            </button>
            <button type="button" className="btn" onClick={() => runtime.reset()}>
              重置练习页
            </button>
          </div>
        </header>

        <p className="config-desc">
          {config.description}
          {config.builtinFlawed && <span className="badge badge--danger">内置缺陷配置</span>}
        </p>

        <div className="layout">
          <section className="layout__practice" aria-label="练习页面">
            <PracticePage />
          </section>
          <section className="layout__workbench" aria-label="验收工作台">
            <nav className="tabs" role="tablist">
              {TABS.map((t) => (
                <button
                  key={t.key}
                  type="button"
                  role="tab"
                  aria-selected={tab === t.key}
                  className={`tabs__item ${tab === t.key ? 'is-active' : ''}`}
                  onClick={() => setTab(t.key)}
                >
                  {t.label}
                </button>
              ))}
            </nav>
            <div className="tabs__panel">
              {tab === 'steps' && <StepsPanel config={config} steps={steps} onChange={updateSteps} />}
              {tab === 'run' && (
                <RunPanel
                  steps={steps}
                  latestRun={latestRun}
                  onRun={handleRun}
                  onReplayState={replayFromLatest}
                />
              )}
              {tab === 'replay' && (
                <ReplayPanel steps={steps} runs={runs} onReplayState={replayFromHistory} />
              )}
              {tab === 'history' && <HistoryPanel runs={runs} onDelete={deleteRun} />}
            </div>
          </section>
        </div>
      </div>
    </RuntimeContext.Provider>
  );
}

export default function App() {
  const [configs] = useState<PracticeConfig[]>(() => {
    const custom = storage.loadCustomConfigs();
    return [...BUILTIN_CONFIGS, ...custom];
  });
  const [configId, setConfigId] = useState<string>(BUILTIN_CONFIGS[0].id);
  const config = useMemo(
    () => configs.find((c) => c.id === configId) ?? configs[0],
    [configs, configId],
  );

  // 通过事件解耦：外壳内部的切换选择器通知父组件换配置，外壳整体重挂载并保留各配置的存储数据
  const switchRef = useRef<(id: string) => void>(setConfigId);
  switchRef.current = setConfigId;
  useEffect(() => {
    const handler = (e: Event) =>
      switchRef.current((e as CustomEvent<string>).detail);
    window.addEventListener('kb:switch-config', handler);
    return () => window.removeEventListener('kb:switch-config', handler);
  }, []);

  return <RuntimeShell key={config.id} config={config} configs={configs} />;
}
