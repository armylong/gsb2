import { useState } from 'react';
import { WorkbenchProvider, useWorkbench } from './state/WorkbenchContext';
import { Header, ScenarioBar } from './components/Header';
import { DirectoryPanel } from './components/DirectoryPanel';
import { RulesPanel } from './components/RulesPanel';
import { PreviewPanel } from './components/PreviewPanel';
import { PlanPanel } from './components/PlanPanel';
import { RecordsView } from './components/RecordsView';
import { IconEye, IconList, IconClose, IconInfo } from './components/icons';

function ScenarioHint() {
  const { scenario } = useWorkbench();
  const [dismissedId, setDismissedId] = useState<string | null>(null);
  if (dismissedId === scenario.id) return null;
  return (
    <div className="banner info" style={{ marginBottom: 14 }}>
      <IconInfo width={16} height={16} style={{ marginTop: 2, flex: '0 0 auto' }} />
      <div style={{ flex: 1 }}>
        <div className="banner-title">怎么试这个例子</div>
        {scenario.hint}
      </div>
      <button
        className="icon-btn"
        aria-label="关闭示例提示"
        onClick={() => setDismissedId(scenario.id)}
        style={{ flex: '0 0 auto', marginTop: -2 }}
      >
        <IconClose width={14} height={14} />
      </button>
    </div>
  );
}

function Bench() {
  const { view, tab, setTab, preview, plan } = useWorkbench();

  if (view === 'records') {
    return <RecordsView />;
  }

  const errorCount = preview.issues.filter((i) => i.level === 'error').length;

  return (
    <>
      <ScenarioBar />
      <main className="work-grid">
        <DirectoryPanel />
        <RulesPanel />
        <section className="right-panel" aria-label="预览与执行">
          <div className="tab-bar" role="tablist">
            <button
              className={`tab-btn ${tab === 'preview' ? 'active' : ''}`}
              role="tab"
              aria-selected={tab === 'preview'}
              onClick={() => setTab('preview')}
            >
              <IconEye width={15} height={15} />
              预览与校验
              {errorCount > 0 && <span className="tab-pill">{errorCount}</span>}
            </button>
            <button
              className={`tab-btn ${tab === 'plan' ? 'active' : ''}`}
              role="tab"
              aria-selected={tab === 'plan'}
              onClick={() => setTab('plan')}
            >
              <IconList width={15} height={15} />
              执行清单
              {plan && <span className="tab-pill" style={{ background: 'var(--primary-soft)', color: 'var(--primary)' }}>{plan.steps.length} 步</span>}
            </button>
          </div>
          <div className="tab-body">
            <ScenarioHint />
            {tab === 'preview' ? <PreviewPanel /> : <PlanPanel />}
          </div>
        </section>
      </main>
    </>
  );
}

export default function App() {
  return (
    <WorkbenchProvider>
      <div className="app-shell">
        <Header />
        <Bench />
      </div>
    </WorkbenchProvider>
  );
}
