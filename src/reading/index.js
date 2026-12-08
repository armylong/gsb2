/**
 * 阅读包入口（每个页面首屏加载）
 *
 * 只安装被动采集：PerformanceObserver + 访问生命周期 + 键入帧探针。
 * 记账区界面（面板 / 导出 / 自检）不在这里加载，见 ledger 动态入口。
 */
import { installLifecycle } from './lifecycle.js';
import { installCollectors } from './collectors.js';
import { installTypingProbe } from './typing-probe.js';
import { isLedgerOpen, openLedger, toggleLedger } from './ledger-loader.js';
import {
  beginVisit,
  getCurrentVisitId,
  recordNavigation,
} from './visit-store.js';

installLifecycle();
installCollectors();
installTypingProbe();

/**
 * 站内软切页：用 pushState 更新 URL 并新开一次访问。
 * 页面层负责替换正文，这里只负责“归档边界”。
 */
export function softNavigate(url, meta = {}) {
  const target = new URL(url, location.href);
  if (target.origin !== location.origin) {
    location.href = target.href;
    return null;
  }
  history.pushState(
    { __readingSoft: true, path: target.pathname + target.search },
    '',
    target.href,
  );
  const visit = beginVisit(meta.kind ?? 'soft:navigate', {
    endReason: 'soft:navigate',
    title: meta.title,
    path: target.pathname,
    search: target.search,
    entryWindowStart: performance.timeOrigin + performance.now(),
  });
  recordNavigation(null);
  return visit.visitId;
}

/* 同一文档内通过 popstate 回到软切页条目时，lifecycle 已开新访问 */
export function currentVisitId() {
  return getCurrentVisitId();
}

/* 页面上的“体验记账”开关：首次点击才拉取面板包 */
export const READING_API = {
  softNavigate,
  currentVisitId,
  openLedger,
  toggleLedger,
  isLedgerOpen,
};

