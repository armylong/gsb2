// 全局唯一的跨区共享状态。两个区域都读写这里，
// 所以窄↔宽来回切换时筛选条件不会丢、不需要重建任何模块。
import { GRADES } from './grading-data.js';

const listeners = new Set();

export const store = {
  filter: '全部', // 全部 | 4A | 3A | 2A | 1A | 等外
  drawerOpen: false, // 窄屏例图抽屉是否打开（仅窄屏有意义，宽屏回到并列布局）
};

export const FILTERS = ['全部', ...GRADES.map((g) => g.grade)];

export function setFilter(grade) {
  if (!FILTERS.includes(grade) || store.filter === grade) return;
  store.filter = grade;
  for (const fn of listeners) fn({ type: 'filter', value: grade });
}

export function setDrawerOpen(open) {
  if (store.drawerOpen === open) return;
  store.drawerOpen = open;
  for (const fn of listeners) fn({ type: 'drawer', value: open });
}

export function subscribe(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
