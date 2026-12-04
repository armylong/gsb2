import { useState } from 'react';
import { WorkspaceProvider, useWorkspace } from './workspace';
import { StepRail, SourceSwitcher, ToastHost } from './components/Stepper';
import { LoadStep } from './components/LoadStep';
import { MappingStep } from './components/MappingStep';
import { ReviewStep } from './components/ReviewStep';
import { MergeStep } from './components/MergeStep';
import { ExportStep } from './components/ExportStep';
import { Button } from './components/ui';

const NEXT_LABEL = ['下一步：列对应', '下一步：读法与核对', '下一步：合并冲突', '下一步：预览与导出'];

function TopBar() {
  const { resetAll } = useWorkspace();
  const [armed, setArmed] = useState(false);
  return (
    <header className="topbar">
      <div className="topbar-inner">
        <div className="brand">
          <span className="brand-mark" aria-hidden>
            <svg width="21" height="21" viewBox="0 0 24 24" fill="none">
              <rect x="3" y="4" width="18" height="16" rx="2.5" stroke="currentColor" strokeWidth="1.8" />
              <path d="M3 9.5h18M9 9.5V20M15 9.5V20" stroke="currentColor" strokeWidth="1.6" />
              <path d="M6 13h2M6 16h2M12 13h2M12 16h2M18 13h.01M18 16h.01" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
            </svg>
          </span>
          <span className="brand-text">
            <h1>手工测量表 · 本地导入核对台</h1>
            <span className="brand-sub">两份 CSV 的少行问题，在浏览器里逐行讲清楚</span>
          </span>
        </div>
        <div className="topbar-right">
          <span className="local-badge"><span className="pulse" /><span className="txt">纯本地运行 · 不上传文件</span></span>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              if (!armed) {
                setArmed(true);
                window.setTimeout(() => setArmed(false), 3000);
                return;
              }
              resetAll();
              setArmed(false);
            }}
          >
            {armed ? '再点一次确认清空全部' : '重置工作台'}
          </Button>
        </div>
      </div>
    </header>
  );
}

function StepNav() {
  const { step, goStep } = useWorkspace();
  return (
    <div className="step-nav">
      <Button variant="secondary" onClick={() => goStep(step - 1)} disabled={step === 0}>
        ← 上一步
      </Button>
      <span className="hint-text">
        进度会自动保存在本浏览器（localStorage），刷新不丢；所有数据仅存于本机。
      </span>
      {step < 4 ? (
        <Button variant="primary" onClick={() => goStep(step + 1)}>
          {NEXT_LABEL[step]} →
        </Button>
      ) : (
        <Button variant="primary" onClick={() => goStep(0)}>
          ↺ 回到第 1 步复查原稿
        </Button>
      )}
    </div>
  );
}

function Shell() {
  const { step, activeSource } = useWorkspace();
  return (
    <div className="app">
      <TopBar />
      <main className="container">
        <StepRail />
        {step === 0 && <LoadStep />}
        {step === 1 && (
          <>
            <SourceSwitcher />
            <MappingStep />
          </>
        )}
        {step === 2 && (
          <>
            <SourceSwitcher />
            <ReviewStep key={activeSource} />
          </>
        )}
        {step === 3 && <MergeStep />}
        {step === 4 && <ExportStep />}
        <StepNav />
      </main>
      <ToastHost />
    </div>
  );
}

export default function App() {
  return (
    <WorkspaceProvider>
      <Shell />
    </WorkspaceProvider>
  );
}
