import { Catalog } from './components/Catalog';
import { DocCard } from './components/DocCard';
import { DocView } from './components/DocView';
import { Inspector } from './components/Inspector';
import { demoReversedReceipts, resetAll, setOnline, toggleCard, useDocState } from './store/docStore';

export default function App() {
  const state = useDocState();
  const currentEntry = state.entries[state.currentId];

  return (
    <div className="app">
      <header className="topbar">
        <div>
          <h1>器材读数说明 · 弱网缓存演示</h1>
          <p className="subtitle">
            先显示本地留存的旧稿（不空等），后台向服务检查；新稿到了先提示、由你决定何时换。
          </p>
        </div>
        <div className="topbar-actions">
          <button
            className={state.online ? 'net online' : 'net offline'}
            onClick={() => setOnline(!state.online)}
          >
            {state.online ? '● 在线（点击断网）' : '● 离线（点击恢复）'}
          </button>
          <button
            disabled={!state.online || !currentEntry}
            title="当前器材正在读旧稿时，连发两份检查：先发的慢、后发的快，回执到达顺序相反"
            onClick={demoReversedReceipts}
          >
            演示：回执顺序相反
          </button>
          <button onClick={resetAll}>重置全部</button>
        </div>
      </header>

      <div className="layout">
        <Catalog />
        <main className="maincol">
          <DocView id={state.currentId} />
          <div className="card-toggle">
            <label>
              <input type="checkbox" checked={state.cardVisible} onChange={toggleCard} /> 显示小卡片（与正文页共享同一次请求）
            </label>
          </div>
          {state.cardVisible && <DocCard id={state.currentId} />}
        </main>
        <Inspector />
      </div>
    </div>
  );
}
