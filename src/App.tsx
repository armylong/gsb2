import { useEffect } from 'react';
import { ReviewProvider, useReview } from './state/store';
import { LeftPanel } from './components/LeftPanel';
import { GridStage } from './components/GridStage';
import { RightPanel } from './components/RightPanel';
import { CompareView } from './components/CompareView';

function BrandMark() {
  return (
    <span className="brand-mark" aria-hidden="true">
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none">
        <rect x="3" y="3" width="18" height="18" rx="2" stroke="#fff" strokeWidth="1.8" />
        <path d="M9 3v18M15 3v18M3 9h18M3 15h18" stroke="#fff" strokeWidth="1.1" opacity="0.75" />
        <circle cx="12" cy="12" r="2.4" fill="#ffd98a" />
      </svg>
    </span>
  );
}

function Header() {
  const store = useReview();

  const switchTab = (tab: 'workbench' | 'compare') => {
    store.setTab(tab);
    try {
      window.history.replaceState(null, '', tab === 'compare' ? '#/compare' : '#/workbench');
    } catch {
      /* ignore */
    }
  };

  return (
    <header className="app-header">
      <div className="brand">
        <BrandMark />
        <span>
          <h1>圆点格计数 · 本地复核台</h1>
          <p>透明片圆点样片 × 可平移旋转方格 · 规则可追溯 · 数据不出浏览器</p>
        </span>
      </div>
      <span className="header-spacer" />
      <div className="seg" role="tablist" aria-label="视图切换">
        <button className={store.tab === 'workbench' ? 'active' : ''} onClick={() => switchTab('workbench')} role="tab">
          计数工作台
        </button>
        <button className={store.tab === 'compare' ? 'active' : ''} onClick={() => switchTab('compare')} role="tab">
          两次对比
        </button>
      </div>
      <button
        className="icon-btn"
        onClick={store.toggleTheme}
        title={store.theme === 'light' ? '切换深色界面' : '切换浅色界面'}
        aria-label="切换主题"
      >
        {store.theme === 'light' ? (
          <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <path d="M21 12.8A9 9 0 1111.2 3 7 7 0 0021 12.8z" />
          </svg>
        ) : (
          <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <circle cx="12" cy="12" r="4" />
            <path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />
          </svg>
        )}
      </button>
    </header>
  );
}

function Shell() {
  const store = useReview();

  // 深链: #/compare 直接打开对比页; ?demo=1 自动载入演示对比(供课堂/截图验证)。
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get('demo') === '1') {
      store.loadDemoCompare();
      return;
    }
    if (window.location.hash.includes('compare')) store.setTab('compare');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="app-shell">
      <Header />
      {store.tab === 'workbench' ? (
        <main className="workbench">
          <LeftPanel />
          <GridStage />
          <RightPanel />
        </main>
      ) : (
        <main className="view-scroll">
          <CompareView />
        </main>
      )}
      {store.toast && <div className="toast" role="status">{store.toast}</div>}
    </div>
  );
}

export default function App() {
  return (
    <ReviewProvider>
      <Shell />
    </ReviewProvider>
  );
}
