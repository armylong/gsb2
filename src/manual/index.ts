/**
 * 手册模块的唯一出口。
 *
 * 优化版入口用 `() => import('./manual')` 动态加载本模块 —— 整个 handbook-data
 * （700 条规则）与面板代码被 Rollup 切到独立的 manual chunk；
 * 对照版入口直接 `import * as manualApi from './manual'` 静态引入，
 * 同一模块图被合进首屏入口包。
 */
export { mountManualDrawer } from './manual-panel';
export type { ManualDrawerHandle, MountManualOptions } from './manual-panel';
export { MANUAL_SECTIONS, MANUAL_TOTAL_RULES, MANUAL_VERSION } from './handbook-data';
export type { ManualRule, ManualSection } from './handbook-data';
