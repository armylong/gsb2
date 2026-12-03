import { store, useAppState } from '../store';
import { openPalette } from '../palette';
import { navigate } from '../router';
import { DOC_PAGES, NAV_GROUPS, pageTitle } from '../data/docs';
import type { ReactNode } from 'react';

function PaletteIcon() {
  return (
    <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true">
      <path fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" d="M21 21l-4.3-4.3M10.5 18a7.5 7.5 0 1 1 0-15 7.5 7.5 0 0 1 0 15Z" />
    </svg>
  );
}

function ThemeIcon({ dark }: { dark: boolean }) {
  return dark ? (
    <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
      <path fill="currentColor" d="M20.4 14.2A8.5 8.5 0 0 1 9.8 3.6a8.5 8.5 0 1 0 10.6 10.6Z" />
    </svg>
  ) : (
    <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
      <path fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" d="M12 3v2m0 14v2M5.6 5.6l1.4 1.4m10 10 1.4 1.4M3 12h2m14 0h2M5.6 18.4l1.4-1.4m10-10 1.4-1.4M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8Z" />
    </svg>
  );
}

function Header({ route }: { route: string }) {
  const state = useAppState();
  const modKey = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/i.test(navigator.platform) ? '⌘' : 'Ctrl';

  const toggleFaultChip = () => {
    const next = !state.directoryFault;
    store.set({ directoryFault: next });
    store.addToast(
      next ? 'warn' : 'success',
      next ? '目录故障模拟已开启' : '目录服务已恢复',
      next ? '打开命令面板查询目录，可看到内置失败态与「重试目录」' : '目录检索将恢复正常延迟与结果',
    );
  };

  return (
    <header className="topbar">
      <div className="topbar-left">
        <button
          type="button"
          className="icon-btn mobile-only"
          aria-label="打开导航"
          onClick={() => store.set({ mobileNavOpen: true })}
        >
          <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
            <path fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" d="M4 7h16M4 12h16M4 17h16" />
          </svg>
        </button>
        <button
          type="button"
          className="icon-btn desktop-only"
          aria-label={state.sidebarCollapsed ? '展开侧边导航' : '折叠侧边导航'}
          title={state.sidebarCollapsed ? '展开侧边导航' : '折叠侧边导航'}
          onClick={() => store.set({ sidebarCollapsed: !state.sidebarCollapsed })}
        >
          <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
            <path fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" d="M4 6h16M4 12h10M4 18h16" />
          </svg>
        </button>
        <nav className="breadcrumb" aria-label="当前位置">
          <span className="breadcrumb-root">匠造工坊</span>
          <span className="breadcrumb-sep">/</span>
          <span className="breadcrumb-current">{DOC_PAGES[route]?.icon} {pageTitle(route)}</span>
        </nav>
      </div>

      <div className="topbar-right">
        <button
          type="button"
          className={`dir-chip${state.directoryFault ? ' is-fault' : ''}`}
          onClick={toggleFaultChip}
          title="点击切换目录故障模拟（也可在命令面板执行同名命令）"
        >
          <span className="status-dot" />
          <span className="dir-chip-text">{state.directoryFault ? '目录故障模拟中' : '模拟目录正常'}</span>
        </button>

        <button
          type="button"
          className="icon-btn"
          aria-label="切换主题"
          title="切换深色 / 浅色主题"
          onClick={() => store.set({ theme: state.theme === 'light' ? 'dark' : 'light' })}
        >
          <ThemeIcon dark={state.theme === 'dark'} />
        </button>

        <button type="button" className="icon-btn" aria-label="快捷键说明" title="快捷键与演示说明" onClick={() => store.set({ helpOpen: true })}>
          <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
            <rect x="2.5" y="5" width="19" height="14" rx="2.5" fill="none" stroke="currentColor" strokeWidth="2" />
            <path fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" d="M6 9h.01M10 9h.01M14 9h.01M18 9h.01M7 14h10" />
          </svg>
        </button>

        {/* 需求 1：两个示例页面（以及所有页面）都有的可点开入口 */}
        <button type="button" className="palette-trigger" data-palette-trigger onClick={() => openPalette()}>
          <PaletteIcon />
          <span className="palette-trigger-text">快捷命令</span>
          <kbd className="trigger-kbd">{modKey} K</kbd>
        </button>
      </div>
    </header>
  );
}

function Sidebar({ route }: { route: string }) {
  const state = useAppState();
  return (
    <>
      <aside className={`sidebar${state.sidebarCollapsed ? ' collapsed' : ''}${state.mobileNavOpen ? ' mobile-open' : ''}`}>
        <button
          type="button"
          className="brand"
          onClick={() => {
            navigate('home');
            store.set({ mobileNavOpen: false });
          }}
        >
          <span className="brand-mark" aria-hidden="true">
            <svg viewBox="0 0 32 32" width="26" height="26">
              <path d="M6 22 16 6l10 16Z" fill="currentColor" opacity="0.9" />
              <path d="M11 22l5-8 5 8Z" fill="var(--surface)" />
              <rect x="5" y="23.5" width="22" height="2.6" rx="1.3" fill="currentColor" />
            </svg>
          </span>
          <span className="brand-text">
            <strong>匠造工坊</strong>
            <small>说明站 · Workshop Guide</small>
          </span>
        </button>

        <nav className="sidebar-nav" aria-label="文档导航">
          {NAV_GROUPS.map((group) => (
            <div className="nav-group" key={group.group}>
              <div className="nav-group-title">{group.group}</div>
              {group.pageIds.map((id) => {
                const page = DOC_PAGES[id];
                const active = route === id;
                return (
                  <button
                    key={id}
                    type="button"
                    className={`nav-link${active ? ' active' : ''}`}
                    aria-current={active ? 'page' : undefined}
                    onClick={() => {
                      navigate(id);
                      store.set({ mobileNavOpen: false });
                    }}
                  >
                    <span className="nav-icon" aria-hidden="true">{page.icon}</span>
                    <span className="nav-label">{page.title}</span>
                    {active && <span className="nav-active-bar" />}
                  </button>
                );
              })}
            </div>
          ))}
        </nav>

        <div className="sidebar-foot">
          <button type="button" className="sidebar-palette-btn" onClick={() => openPalette()}>
            <PaletteIcon />
            <span>命令面板</span>
            <kbd>⌘K</kbd>
          </button>
          <p className="sidebar-tip">记不清层级？输入一两个字，回车直达。</p>
        </div>
      </aside>
      {state.mobileNavOpen && (
        <div className="sidebar-backdrop" onClick={() => store.set({ mobileNavOpen: false })} aria-hidden="true" />
      )}
    </>
  );
}

export function Layout({ route, children }: { route: string; children: ReactNode }) {
  const collapsed = useAppState().sidebarCollapsed;
  return (
    <div className={`app-shell${collapsed ? ' shell-collapsed' : ''}`}>
      <Sidebar route={route} />
      <div className="main-column">
        <Header route={route} />
        <main className="main">{children}</main>
        <footer className="site-footer">
          <span>匠造工坊 · 说明站</span>
          <span>共 {Object.keys(DOC_PAGES).length} 个文档页 · 任意页面按 <kbd>⌘K</kbd> / <kbd>Ctrl+K</kbd> 唤起命令面板</span>
        </footer>
      </div>
    </div>
  );
}
