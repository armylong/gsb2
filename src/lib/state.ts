/**
 * 应用状态：两期各自的分段配置、共用模式、最近一份可用的手工色阶。
 *
 * 约定：
 * - 换月份（查看焦点）/ 换统计口径只改变参与分段的数值，从不改写已调好的手工边界文本；
 * - 手工边界输错时保留 lastGood，地图继续用上一份可用色阶，并标注「沿用上一份」；
 * - 共用一套时，两期用合并后的 24 个读数来定界，地图各自着色、图例合并计数。
 */

import {
  MONTH_IDS,
  allReadings,
  type Metric,
  type MonthId,
  type LinkMode,
  type Reading,
} from './model.ts';
import { buildScale, initialSeedText, type BinMethod, type Scale } from './scales.ts';
import type { ThemeName } from './theme.ts';

export type BucketKey = MonthId | 'shared';

export interface BucketConfig {
  method: BinMethod;
  /** 等宽 / 数量分段的请求段数 */
  requested: number;
  /** 手工边界输入框里的文本（可能是无效的） */
  manualDraft: string;
  /** 最近一次通过校验的手工边界文本 */
  manualCommitted: string | null;
}

export type EffectiveBuckets = Record<MonthId, ResolvedBucket>;

export interface ResolvedBucket {
  key: BucketKey;
  config: BucketConfig;
  /** 参与分段的数值（有数据且可折算） */
  values: number[];
  /** 参与分段的读数（共用模式含两期 24 条） */
  readings: Reading[];
  scale: Scale | null;
  /** 手工输入有误时的说明 */
  error?: string;
  /** 手工输入有误、正在沿用上次可用色阶 */
  usingLastGood: boolean;
  /** 手工边界外的有数据区块个数 */
  outside: number;
}

export interface AppState {
  theme: ThemeName;
  metric: Metric;
  link: LinkMode;
  /** 当前查看 / 导出单期的月份 */
  focusMonth: MonthId;
  shared: BucketConfig;
  mar: BucketConfig;
  apr: BucketConfig;
  lastGood: Record<BucketKey, Scale | null>;
}

export const DEFAULT_REQUESTED = 4;
export const MAX_REQUESTED = 5;

export function createInitialState(theme: ThemeName = 'light', metric: Metric = 'count'): AppState {
  const all = allReadings(metric);
  const valuesOf = (rows: Reading[]) =>
    rows.filter((r) => r.value !== null).map((r) => r.value as number);
  const seedShared = initialSeedText(valuesOf([...all.mar, ...all.apr]));
  const seedMar = initialSeedText(valuesOf(all.mar));
  const seedApr = initialSeedText(valuesOf(all.apr));
  return {
    theme,
    metric,
    link: 'separate',
    focusMonth: 'mar',
    shared: { method: 'equal', requested: DEFAULT_REQUESTED, manualDraft: seedShared, manualCommitted: seedShared },
    mar: { method: 'equal', requested: DEFAULT_REQUESTED, manualDraft: seedMar, manualCommitted: seedMar },
    apr: { method: 'equal', requested: DEFAULT_REQUESTED, manualDraft: seedApr, manualCommitted: seedApr },
    lastGood: { shared: null, mar: null, apr: null },
  };
}

export function configOf(state: AppState, key: BucketKey): BucketConfig {
  return key === 'shared' ? state.shared : key === 'mar' ? state.mar : state.apr;
}

function withConfig(state: AppState, key: BucketKey, next: BucketConfig): AppState {
  if (key === 'shared') return { ...state, shared: next };
  if (key === 'mar') return { ...state, mar: next };
  return { ...state, apr: next };
}

export function monthsOf(key: BucketKey): MonthId[] {
  return key === 'shared' ? [...MONTH_IDS] : [key];
}

export function valuesFor(state: AppState, key: BucketKey, metric: Metric = state.metric): number[] {
  const all = allReadings(metric);
  return monthsOf(key)
    .flatMap((m) => all[m])
    .filter((r) => r.value !== null)
    .map((r) => r.value as number);
}

export function readingsFor(state: AppState, key: BucketKey, metric: Metric = state.metric): Reading[] {
  const all = allReadings(metric);
  return monthsOf(key).flatMap((m) => all[m]);
}

export function resolveBucket(state: AppState, key: BucketKey): ResolvedBucket {
  const config = configOf(state, key);
  const values = valuesFor(state, key);
  const readings = readingsFor(state, key);
  const built = buildScale(config.method, config.requested, config.manualDraft, values);
  let scale = built.scale;
  let error = built.error;
  let usingLastGood = false;
  if (config.method === 'manual' && error) {
    scale = state.lastGood[key] ?? scale;
    usingLastGood = state.lastGood[key] !== null && state.lastGood[key] !== undefined;
  }
  let outside = 0;
  if (scale) {
    const lo = scale.bins[0]?.lo;
    const hi = scale.bins[scale.bins.length - 1]?.hi;
    outside = values.filter((v) => (lo !== undefined && v < lo) || (hi !== undefined && v > hi)).length;
  }
  return { key, config, values, readings, scale, error, usingLastGood, outside };
}

/** 本月实际使用的色阶与配置：共用模式取共用，否则取本期。 */
export function effectiveBuckets(state: AppState): EffectiveBuckets {
  const out = {} as EffectiveBuckets;
  for (const m of MONTH_IDS) {
    const key: BucketKey = state.link === 'shared' ? 'shared' : m;
    const resolved = resolveBucket(state, key);
    out[m] = {
      ...resolved,
      key,
      readings: readingsFor(state, m),
      values: readingsFor(state, m)
        .filter((r) => r.value !== null)
        .map((r) => r.value as number),
    };
  }
  return out;
}

/** 把「当前有效」的手工色阶记入 lastGood，供输错时回退。 */
function rememberControls(state: AppState, next: AppState): AppState {
  const lastGood = { ...state.lastGood };
  for (const key of ['shared', 'mar', 'apr'] as BucketKey[]) {
    const cfg = configOf(next, key);
    if (cfg.method !== 'manual') {
      lastGood[key] = null;
      continue;
    }
    const values = valuesFor(next, key);
    const built = buildScale('manual', cfg.requested, cfg.manualDraft, values);
    if (built.scale && !built.error) lastGood[key] = built.scale;
  }
  return { ...next, lastGood };
}

export type Action =
  | { type: 'set-theme'; theme: ThemeName }
  | { type: 'set-metric'; metric: Metric }
  | { type: 'set-link'; link: LinkMode }
  | { type: 'set-focus'; month: MonthId }
  | { type: 'set-method'; key: BucketKey; method: BinMethod }
  | { type: 'set-requested'; key: BucketKey; requested: number }
  | { type: 'set-manual-draft'; key: BucketKey; text: string }
  | { type: 'commit-manual'; key: BucketKey }
  | { type: 'revert-manual'; key: BucketKey }
  | { type: 'seed-manual'; key: BucketKey }
  | { type: 'copy-bucket'; from: BucketKey; to: BucketKey };

export function reducer(state: AppState, action: Action): AppState {
  switch (action.type) {
    case 'set-theme':
      return { ...state, theme: action.theme };
    case 'set-metric': {
      if (action.metric === state.metric) return state;
      // 换口径不改写已调好的手工边界；只在从未输入过时才补种子。
      const fill = (cfg: BucketConfig, key: BucketKey): BucketConfig =>
        cfg.method === 'manual' && !cfg.manualDraft.trim()
          ? {
              ...cfg,
              manualDraft: initialSeedText(valuesFor({ ...state, metric: action.metric }, key)),
            }
          : cfg;
      return rememberControls(state, {
        ...state,
        metric: action.metric,
        shared: fill(state.shared, 'shared'),
        mar: fill(state.mar, 'mar'),
        apr: fill(state.apr, 'apr'),
      });
    }
    case 'set-link':
      return action.link === state.link ? state : rememberControls(state, { ...state, link: action.link });
    case 'set-focus':
      return { ...state, focusMonth: action.month };
    case 'set-method': {
      const cfg = configOf(state, action.key);
      let next = { ...cfg, method: action.method };
      if (action.method === 'manual' && !cfg.manualDraft.trim()) {
        const seed = initialSeedText(valuesFor(state, action.key));
        next = { ...next, manualDraft: seed, manualCommitted: cfg.manualCommitted ?? seed };
      }
      return rememberControls(state, withConfig(state, action.key, next));
    }
    case 'set-requested': {
      const cfg = configOf(state, action.key);
      return rememberControls(
        state,
        withConfig(state, action.key, { ...cfg, requested: Math.max(1, Math.min(MAX_REQUESTED, Math.round(action.requested))) }),
      );
    }
    case 'set-manual-draft': {
      const cfg = configOf(state, action.key);
      return rememberControls(state, withConfig(state, action.key, { ...cfg, method: 'manual', manualDraft: action.text }));
    }
    case 'commit-manual': {
      const cfg = configOf(state, action.key);
      const built = buildScale('manual', cfg.requested, cfg.manualDraft, valuesFor(state, action.key));
      if (!built.scale || built.error) return state;
      return rememberControls(
        state,
        withConfig(state, action.key, { ...cfg, method: 'manual', manualCommitted: cfg.manualDraft }),
      );
    }
    case 'revert-manual': {
      const cfg = configOf(state, action.key);
      if (!cfg.manualCommitted) return state;
      return rememberControls(
        state,
        withConfig(state, action.key, { ...cfg, method: 'manual', manualDraft: cfg.manualCommitted }),
      );
    }
    case 'seed-manual': {
      const cfg = configOf(state, action.key);
      const text = initialSeedText(valuesFor(state, action.key));
      return rememberControls(state, withConfig(state, action.key, { ...cfg, method: 'manual', manualDraft: text }));
    }
    case 'copy-bucket': {
      const from = configOf(state, action.from);
      return rememberControls(state, withConfig(state, action.to, { ...from }));
    }
    default:
      return state;
  }
}
