import { shortSnippet } from './util';
import { CATEGORY_META, type RiskAction, type RiskCategory, type RiskItem, type SanitizeLimits } from './types';

export const ACTION_LABELS: Record<RiskAction, string> = {
  removed: '已移除',
  rewritten: '已改写',
  neutralized: '已中和',
  blocked: '已拦截',
};

export const SEVERITY_ORDER: Record<RiskItem['severity'], number> = { high: 0, medium: 1, low: 2, info: 3 };

export const SEVERITY_LABELS: Record<RiskItem['severity'], string> = {
  high: '高',
  medium: '中',
  low: '低',
  info: '提示',
};

interface StoredRisk extends RiskItem {
  oid: number;
}

/**
 * Collects findings during sanitization. Identical findings (same category,
 * element, attribute and detail) are collapsed into one entry with a count so
 * a hostile document full of the same trick cannot flood the report.
 */
export class RiskLedger {
  private items: StoredRisk[] = [];
  private byKey = new Map<string, StoredRisk>();
  private nextId = 1;
  private suppressed = 0;

  constructor(private limits: SanitizeLimits) {}

  add(category: RiskCategory, opts: {
    action: RiskAction;
    detail: string;
    element?: string;
    attribute?: string;
    snippet?: string;
    severity?: RiskItem['severity'];
    label?: string;
  }): void {
    const meta = CATEGORY_META[category];
    const key = [category, opts.element ?? '', opts.attribute ?? '', opts.detail, opts.snippet ?? ''].join('\u0001');
    const existing = this.byKey.get(key);
    if (existing) {
      existing.count = (existing.count ?? 1) + 1;
      return;
    }
    if (this.items.length >= this.limits.maxRisks) {
      this.suppressed++;
      return;
    }
    const item: StoredRisk = {
      oid: this.nextId++,
      category,
      severity: opts.severity ?? meta.severity,
      label: opts.label ?? meta.label,
      action: opts.action,
      element: opts.element,
      attribute: opts.attribute,
      detail: opts.detail,
      snippet: opts.snippet ? shortSnippet(opts.snippet, 110) : undefined,
      count: 1,
    };
    this.items.push(item);
    this.byKey.set(key, item);
  }

  get count(): number {
    return this.items.length;
  }

  get suppressedCount(): number {
    return this.suppressed;
  }

  /** Number of distinct malicious categories that produced a finding. */
  get categoryCount(): number {
    const set = new Set<RiskCategory>();
    for (const item of this.items) set.add(item.category);
    return set.size;
  }

  list(): RiskItem[] {
    return [...this.items]
      .sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity])
      .map(({ oid: _oid, ...rest }) => rest);
  }

  summary(): Record<RiskAction, number> {
    const counts: Record<RiskAction, number> = { removed: 0, rewritten: 0, neutralized: 0, blocked: 0 };
    for (const item of this.items) counts[item.action] += item.count ?? 1;
    return counts;
  }
}

export { CATEGORY_META };
