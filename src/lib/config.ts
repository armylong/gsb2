import type { ColumnDef, StoredColumnConfig, StoredColumnConfigV3 } from './types';

export const STORAGE_KEY = 'collation-grid:column-config:v3';
/** 刷新后恢复横向位置也一并持久化 */
export const SCROLL_KEY = 'collation-grid:scroll:v1';

export function defaultConfig(columns: ColumnDef[]): StoredColumnConfigV3 {
  return {
    schemaVersion: 3,
    order: columns.map((c) => c.id),
    hidden: [],
    widths: {},
    // 词条列恒冻, 默认再冻第一出处列
    frozenCount: 2,
  };
}

/**
 * 把任意历史/外部配置校正到当前列集合:
 * - 仍存在的列保持原次序、宽度、隐藏状态
 * - 样例后来新增的列按当前默认次序追加到末尾
 * - 已删除的列(及其宽度)丢弃, 不报错
 * - 冻结数钳制到 [1, 可见列数], 保证至少词条列冻结且不越界
 */
export function reconcileConfig(
  raw: unknown,
  columns: ColumnDef[],
): StoredColumnConfigV3 | null {
  if (!raw || typeof raw !== 'object') return null;
  const currentIds = columns.map((c) => c.id);
  const idSet = new Set(currentIds);

  let cfg: StoredColumnConfigV3;
  const r = raw as Record<string, unknown>;

  if (r.schemaVersion === 3) {
    const stored = raw as StoredColumnConfigV3;
    if (!Array.isArray(stored.order)) return null;
    cfg = {
      schemaVersion: 3,
      order: stored.order.filter((id): id is string => typeof id === 'string' && idSet.has(id)),
      hidden: Array.isArray(stored.hidden)
        ? stored.hidden.filter((id): id is string => idSet.has(id))
        : [],
      widths:
        stored.widths && typeof stored.widths === 'object'
          ? Object.fromEntries(
              Object.entries(stored.widths).filter(([id]) => idSet.has(id)),
            )
          : {},
      frozenCount: Number.isFinite(stored.frozenCount) ? stored.frozenCount : 2,
    };
  } else if ((r as { version?: number }).version === 2) {
    // v2: { version:2, columns:[{id,w,hide?}], pin } —— pin 是出处列冻结数, 词条另算
    const v2 = raw as {
      version: 2;
      columns: { id: string; w: number; hide?: boolean }[];
      pin: number;
    };
    if (!Array.isArray(v2.columns)) return null;
    const live = v2.columns.filter((c) => idSet.has(c.id));
    cfg = {
      schemaVersion: 3,
      order: live.map((c) => c.id),
      hidden: live.filter((c) => c.hide).map((c) => c.id),
      widths: Object.fromEntries(live.map((c) => [c.id, c.w])),
      frozenCount: 1 + (Number.isFinite(v2.pin) ? v2.pin : 0),
    };
  } else {
    return null;
  }

  // 新增列(配置里没有的)按默认次序追加
  for (const id of currentIds) {
    if (!cfg.order.includes(id)) cfg.order.push(id);
  }
  // 防御: 去重
  cfg.order = [...new Set(cfg.order)];
  cfg.hidden = [...new Set(cfg.hidden.filter((id) => idSet.has(id)))];

  const visibleCount = cfg.order.length - cfg.hidden.length;
  cfg.frozenCount = Math.min(Math.max(1, Math.round(cfg.frozenCount)), Math.max(1, visibleCount));
  return cfg;
}

export function loadConfig(columns: ColumnDef[]): StoredColumnConfigV3 {
  try {
    const text = localStorage.getItem(STORAGE_KEY);
    if (!text) return defaultConfig(columns);
    const reconciled = reconcileConfig(JSON.parse(text), columns);
    return reconciled ?? defaultConfig(columns);
  } catch {
    return defaultConfig(columns);
  }
}

export function saveConfig(cfg: StoredColumnConfigV3): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(cfg));
  } catch {
    /* 隐私模式等场景: 静默降级, 组件仍可用 */
  }
}

export function clearConfig(): void {
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {
    /* ignore */
  }
}

/** 仅用于演示/测试: 直接写入一份历史 v2 配置 */
export function writeLegacyV2ForDemo(columns: ColumnDef[], pin: number): void {
  const legacy = {
    version: 2,
    columns: columns.map((c, i) => ({
      id: c.id,
      w: c.defaultWidth + (i % 2 === 0 ? 24 : 0),
      hide: i === 8,
    })),
    pin,
  };
  localStorage.setItem(STORAGE_KEY, JSON.stringify(legacy));
}
