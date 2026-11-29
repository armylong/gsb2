import { useState } from 'react';
import { useLab } from './hooks/useLab.js';
import { PracticeArea } from './ui/PracticeArea.js';
import { VirtualKeyboard } from './ui/VirtualKeyboard.js';
import { LayoutSwitcher } from './ui/LayoutSwitcher.js';
import { LogPanel } from './ui/LogPanel.js';
import { ReplayPanel } from './ui/ReplayPanel.js';
import { Presets } from './ui/Presets.js';

export default function App() {
  const lab = useLab();
  const [pendingTarget, setPendingTarget] = useState<string | null>(null);

  return (
    <div className="app">
      <header className="app-header">
        <h1>键位组合试验台</h1>
        <p>
          翻译课用虚拟重音键盘：先点重音再打字母出 á，组合失败时两个原符号按顺序落地，
          全程可记录、可撤销、可在两套布局间回放。
        </p>
        <div className="header-actions">
          <button type="button" className="btn-small" onClick={lab.undo} disabled={lab.state.past.length === 0}>
            撤销
          </button>
          <button type="button" className="btn-small" onClick={lab.redo} disabled={lab.state.future.length === 0}>
            重做
          </button>
          <button
            type="button"
            className="btn-small btn-danger-text"
            onClick={() => {
              lab.reset();
              setPendingTarget(null);
            }}
          >
            重置练习框
          </button>
        </div>
      </header>

      <main className="app-main">
        <div className="col col-left">
          <LayoutSwitcher lab={lab} pendingTarget={pendingTarget} onPendingTargetChange={setPendingTarget} />
          <section className="panel">
            <PracticeArea lab={lab} />
            <VirtualKeyboard lab={lab} />
          </section>
          <Presets lab={lab} />
        </div>
        <div className="col col-right">
          <LogPanel lab={lab} />
          <ReplayPanel lab={lab} />
        </div>
      </main>
    </div>
  );
}
