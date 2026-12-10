// 抽屉特性的异步入口（优化版）。
// 主入口 main.js 只在首次需要抽屉时才 import 本模块，
// 于是 DrawerShell / 滚动策略 / 共享插图模块以及两篇文稿
// 各自形成独立 chunk，在请求瀑布里表现为“打开抽屉时才加入”。
import { DrawerShell } from './DrawerShell.js';
import { createOptimizedScrollStrategy } from './scroll-strategies.js';

export function mountOptimizedDrawer() {
  // 两篇文稿分别是独立动态 chunk：短稿（直达故障稿）与长图文按需加载。
  const loadDoc = async (docId) => {
    if (docId === 'short') {
      const mod = await import('./docs/short.js');
      return mod.default;
    }
    if (docId === 'long') {
      const mod = await import('./docs/long.js');
      return mod.default;
    }
    throw new Error(`未知故障稿: ${docId}`);
  };

  const strategy = createOptimizedScrollStrategy();
  const shell = new DrawerShell({ loadDoc, strategy });
  return shell;
}
