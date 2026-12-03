import { useEffect } from 'react';
import { store, useAppState } from './store';
import { togglePalette } from './palette';
import { useHashRoute } from './router';
import { DOC_PAGES } from './data/docs';
import { Layout } from './components/Layout';
import { HomePage } from './components/HomePage';
import { EquipmentPage } from './components/EquipmentPage';
import { DocPageView } from './components/DocPageView';
import { CommandPalette } from './components/CommandPalette';
import { ShortcutsModal } from './components/ShortcutsModal';
import { Toasts } from './components/Toasts';

export default function App() {
  const route = useHashRoute();
  const theme = useAppState().theme;

  // 主题落到 <html data-theme>，CSS 变量据此切换。
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);

  // 需求 1：所有页面共用同一个快捷组合 ⌘K / Ctrl+K 打开面板。
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        togglePalette();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  // 路由变化时关掉移动端导航。
  useEffect(() => {
    store.set({ mobileNavOpen: false });
  }, [route]);

  const page = DOC_PAGES[route] ?? DOC_PAGES.home;

  return (
    <>
      <Layout route={page.id}>
        {page.id === 'home' ? <HomePage /> : page.id === 'equipment' ? <EquipmentPage /> : <DocPageView pageId={page.id} />}
      </Layout>

      <CommandPalette />
      <ShortcutsModal />
      <Toasts />
    </>
  );
}
