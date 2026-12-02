import { useCallback, useEffect, useRef, useState } from 'react';
import RecipeTab from './components/RecipeTab';
import ContinuousTab from './components/ContinuousTab';
import { SaveIcon, ScaleIcon, BeakerIcon, SparkIcon } from './components/icons';
import { timeText } from './components/controls';
import {
  archiveCurrentSheet,
  changeStep,
  clearPracticeState,
  defaultPracticeState,
  loadPracticeState,
  makeHalfGridSample,
  makeNoSolutionSample,
  moveLogStep,
  removeLogStep,
  savePracticeState,
  setLogColor,
  setLogCum,
  setLogNet,
  addLogStep,
  undoScaleChange,
  type AnchorSpec,
  type PracticeState,
  type TabId,
} from './lib/weigh';

type SampleKind = 'half' | 'nosol';

export default function App() {
  const [state, setState] = useState<PracticeState>(() => loadPracticeState() ?? defaultPracticeState());
  const [toast, setToast] = useState<string | null>(null);
  const [savedAt, setSavedAt] = useState<number | null>(null);
  const toastTimer = useRef<number | null>(null);

  // 练习进度自动保存到本机浏览器
  useEffect(() => {
    if (savePracticeState(state)) setSavedAt(Date.now());
  }, [state]);

  const notify = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimer.current !== null) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 2800);
  }, []);

  const setTab = useCallback((activeTab: TabId) => {
    setState((s) => ({ ...s, activeTab }));
  }, []);

  const setPortion = useCallback((colorId: string, portions: number) => {
    setState((s) => ({
      ...s,
      config: {
        ...s.config,
        colors: s.config.colors.map((c) => (c.id === colorId ? { ...c, portions } : c)),
      },
    }));
  }, []);

  const setStock = useCallback((colorId: string, stockGrams: number) => {
    setState((s) => ({
      ...s,
      config: {
        ...s.config,
        colors: s.config.colors.map((c) => (c.id === colorId ? { ...c, stockGrams } : c)),
      },
    }));
  }, []);

  const setAnchor = useCallback((anchor: AnchorSpec) => {
    setState((s) => ({ ...s, config: { ...s.config, anchor } }));
  }, []);

  const handleChangeStep = useCallback((step: number) => {
    setState((s) => changeStep(s, step));
  }, []);

  const handleUndoStep = useCallback(() => {
    setState((s) => undoScaleChange(s));
    notify('已撤回本次刻度调整，恢复为原刻度；前后两份称量单仍在存档中');
  }, [notify]);

  const handleArchive = useCallback(() => {
    setState((s) => archiveCurrentSheet(s));
    notify('当前称量单已存入存档');
  }, [notify]);

  const handleAddLog = useCallback(() => setState((s) => addLogStep(s)), []);
  const handleRemoveLog = useCallback((id: string) => setState((s) => removeLogStep(s, id)), []);
  const handleMoveLog = useCallback((id: string, dir: -1 | 1) => setState((s) => moveLogStep(s, id, dir)), []);
  const handleSetLogColor = useCallback((id: string, colorId: string) => setState((s) => setLogColor(s, id, colorId)), []);
  const handleSetLogCum = useCallback((id: string, grams: number) => setState((s) => setLogCum(s, id, grams)), []);
  const handleSetLogNet = useCallback((id: string, grams: number) => setState((s) => setLogNet(s, id, grams)), []);

  const handleApplyTarget = useCallback(
    (grams: number) => {
      setState((s) => ({
        ...s,
        activeTab: 'recipe',
        config: { ...s.config, anchor: { kind: 'total', grams } },
      }));
      notify(`已把最低放大目标 ${grams} g 设为目标总重，请到配方页查看称量单`);
    },
    [notify],
  );

  const handleSaveNow = useCallback(() => {
    const ok = savePracticeState(state);
    setSavedAt(Date.now());
    notify(ok ? '练习进度已保存到本机浏览器' : '保存失败：当前浏览器不允许本地存储');
  }, [state, notify]);

  const loadSample = useCallback(
    (kind: SampleKind) => {
      const label = kind === 'half' ? '样例 A「锁定重量后刚好剩半格」' : '样例 B「加错后无解」';
      const ok = window.confirm(
        `载入${label}？\n\n这会替换当前练习内容；当前进度已自动保存在本机浏览器中（称量单存档也会随进度保留）。`,
      );
      if (!ok) return;
      setState(kind === 'half' ? makeHalfGridSample() : makeNoSolutionSample());
      notify(`已载入${label}`);
    },
    [notify],
  );

  const resetAll = useCallback(() => {
    const ok = window.confirm('重置为默认练习（3:2:1 配方、30g 目标、1g 刻度与示范记录）？当前内容将被替换。');
    if (!ok) return;
    clearPracticeState();
    setState(defaultPracticeState());
    notify('已重置为默认练习');
  }, [notify]);

  return (
    <div className="app-shell">
      <header className="app-header">
        <div className="header-inner">
          <div className="brand">
            <div className="brand-mark" aria-hidden>
              <ScaleIcon width={26} height={26} />
            </div>
            <div className="brand-text">
              <h1>色泥称量练习室</h1>
              <p>手工教室 · 比例换算 · 刻度凑格 · 连续加料纠错 · 超加放大诊断</p>
            </div>
          </div>
          <div className="header-actions">
            <span className="save-status" title="进度在每次修改后自动写入浏览器本地存储">
              {savedAt ? `进度已自动保存 ${timeText(savedAt)}` : '本地进度准备中…'}
            </span>
            <button type="button" className="btn btn-secondary btn-small" onClick={handleSaveNow}>
              <SaveIcon width={15} height={15} />
              保存进度
            </button>
          </div>
        </div>

        <div className="toolbar">
          <nav className="tabs" role="tablist" aria-label="练习视图">
            <button
              type="button"
              role="tab"
              aria-selected={state.activeTab === 'recipe'}
              className={state.activeTab === 'recipe' ? 'tab tab-active' : 'tab'}
              onClick={() => setTab('recipe')}
            >
              <ScaleIcon width={17} height={17} />
              配方与称量单
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={state.activeTab === 'continuous'}
              className={state.activeTab === 'continuous' ? 'tab tab-active' : 'tab'}
              onClick={() => setTab('continuous')}
            >
              <BeakerIcon width={17} height={17} />
              连续加料与放大诊断
            </button>
          </nav>

          <div className="sample-bar" aria-label="内置样例">
            <span className="sample-bar-label">
              <SparkIcon width={15} height={15} />
              内置样例
            </span>
            <button type="button" className="btn btn-sample" onClick={() => loadSample('half')}>
              A · 锁定重量刚好剩半格
            </button>
            <button type="button" className="btn btn-sample btn-sample-bad" onClick={() => loadSample('nosol')}>
              B · 加错后无解
            </button>
            <button type="button" className="btn btn-ghost btn-small" onClick={resetAll}>
              重置练习
            </button>
          </div>
        </div>
      </header>

      <main className="app-main">
        {state.activeTab === 'recipe' ? (
          <RecipeTab
            state={state}
            onSetPortion={setPortion}
            onSetAnchor={setAnchor}
            onChangeStep={handleChangeStep}
            onUndoStep={handleUndoStep}
            onArchive={handleArchive}
          />
        ) : (
          <ContinuousTab
            state={state}
            onAddLog={handleAddLog}
            onRemoveLog={handleRemoveLog}
            onMoveLog={handleMoveLog}
            onSetLogColor={handleSetLogColor}
            onSetLogCum={handleSetLogCum}
            onSetLogNet={handleSetLogNet}
            onSetStock={setStock}
            onApplyTarget={handleApplyTarget}
          />
        )}
      </main>

      <footer className="app-footer">
        色泥比例固定、总重可变：理论值按份数分配，实称值逐格落线；补差顺序固定、最后一格可追溯。
        练习进度仅保存在本机浏览器（localStorage）。
      </footer>

      {toast ? (
        <div className="toast" role="status" aria-live="polite">
          {toast}
        </div>
      ) : null}
    </div>
  );
}
