/**
 * 极简 hash 路由：#/equipment 这样的地址，刷新可保持页面，也支持浏览器前进后退。
 * 不引入 react-router，两个示例页与其余文档页共用同一个 Layout 与命令面板。
 */
import { useEffect, useState } from 'react';
import { DOC_PAGES } from './data/docs';

export function readHashPage(): string {
  if (typeof window === 'undefined') return 'home';
  const raw = window.location.hash.replace(/^#\/?/, '');
  const id = raw.split('/')[0]?.trim();
  return id && DOC_PAGES[id] ? id : 'home';
}

export function useHashRoute(): string {
  const [pageId, setPageId] = useState<string>(readHashPage);
  useEffect(() => {
    const onChange = (): void => {
      setPageId(readHashPage());
      window.scrollTo({ top: 0, behavior: 'auto' });
    };
    window.addEventListener('hashchange', onChange);
    return () => window.removeEventListener('hashchange', onChange);
  }, []);
  return pageId;
}

export function navigate(pageId: string): void {
  if (!DOC_PAGES[pageId]) return;
  if (readHashPage() === pageId) {
    window.scrollTo({ top: 0, behavior: 'smooth' });
    return;
  }
  window.location.hash = `/${pageId}`;
}

/** 生成某页的可分享完整地址。 */
export function pageUrl(pageId: string): string {
  const { origin, pathname } = window.location;
  return `${origin}${pathname}#/${pageId}`;
}

/** 滚动到文档章节；章节元素带 scroll-margin-top 避开吸顶头部。 */
export function scrollToSection(sectionId: string): void {
  const el = document.getElementById(`sec-${sectionId}`);
  if (el) {
    el.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
}
