// 基线版抽屉装配：外壳、朴素抖动策略、短稿与长图文全部静态 import，
// 因此它们连同 SVG 插图与信号模块一起被打进唯一的 baseline-bundle.js，
// 首屏请求瀑布里不存在“打开抽屉时才加入”的抽屉包。
import { DrawerShell } from '../drawer/DrawerShell.js';
import { createBaselineScrollStrategy } from '../drawer/scroll-strategies.js';
import { shortDoc } from '../drawer/docs/short.js';
import { longDoc } from '../drawer/docs/long.js';

export function mountBaselineDrawer() {
  // 同步文稿源：DrawerShell 内部用 Promise.resolve 包裹，接口与异步版一致
  const loadDoc = (docId) => {
    if (docId === 'short') return shortDoc;
    if (docId === 'long') return longDoc;
    throw new Error(`未知故障稿: ${docId}`);
  };
  const strategy = createBaselineScrollStrategy();
  return new DrawerShell({ loadDoc, strategy });
}
