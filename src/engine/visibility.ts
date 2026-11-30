import type { FieldValue, FormDefinition, VisibilityCondition } from './types';

/** 取数组形态的值（复选组） */
export function asArray(v: FieldValue | undefined): string[] {
  return Array.isArray(v) ? (v as string[]) : [];
}

/**
 * 显隐条件求值。条件引用的字段若当前不可见，其值按"无效"处理，
 * 避免被隐藏但保留的旧值继续驱动联动。
 */
export function evalCondition(
  cond: VisibilityCondition,
  values: FormValuesLike,
  visibleIds: Set<string>,
): boolean {
  if ('all' in cond) return cond.all.every((c) => evalCondition(c, values, visibleIds));
  if ('any' in cond) return cond.any.some((c) => evalCondition(c, values, visibleIds));
  if ('not' in cond) return !evalCondition(cond.not, values, visibleIds);

  if ('equals' in cond) {
    const { fieldId, value } = cond.equals;
    if (!visibleIds.has(fieldId)) return false;
    return values[fieldId] === value;
  }
  if ('in' in cond) {
    const { fieldId, values: opts } = cond.in;
    if (!visibleIds.has(fieldId)) return false;
    return opts.includes(values[fieldId] as FieldValue);
  }
  if ('greaterThan' in cond) {
    const { fieldId, value } = cond.greaterThan;
    if (!visibleIds.has(fieldId)) return false;
    return typeof values[fieldId] === 'number' && (values[fieldId] as number) > value;
  }
  if ('checked' in cond) {
    const { fieldId } = cond.checked;
    if (!visibleIds.has(fieldId)) return false;
    return values[fieldId] === true;
  }
  if ('selected' in cond) {
    const { fieldId, values: wanted } = cond.selected;
    if (!visibleIds.has(fieldId)) return false;
    const cur = asArray(values[fieldId]);
    return cur.some((v) => wanted.includes(v));
  }
  return true;
}

type FormValuesLike = Record<string, FieldValue>;

export interface VisibilityResult {
  /** 每字段是否可见，按依赖顺序一轮轮求解到稳定 */
  visible: Record<string, boolean>;
  /** 不可见的条件分支（用于回指：哪个条件挡住了它） */
  blockedBy: Record<string, VisibilityCondition | undefined>;
}

/**
 * 迭代求显隐：字段可依赖同段其他字段，多轮求值直到集合稳定。
 * 恒可见字段没有 visibleWhen。
 */
export function computeVisibility(form: FormDefinition, values: Record<string, FieldValue>): VisibilityResult {
  const visible: Record<string, boolean> = {};
  const blockedBy: Record<string, VisibilityCondition | undefined> = {};
  let changed = true;
  let guard = 0;

  while (changed && guard < form.fields.length + 2) {
    changed = false;
    guard += 1;
    const visibleIds = new Set(Object.keys(visible).filter((id) => visible[id]));
    for (const f of form.fields) {
      let next: boolean;
      if (!f.visibleWhen) {
        next = true;
      } else {
        next = evalCondition(f.visibleWhen, values, visibleIds);
      }
      if (visible[f.id] !== next) {
        visible[f.id] = next;
        blockedBy[f.id] = next ? undefined : f.visibleWhen;
        changed = true;
      }
    }
  }
  return { visible, blockedBy };
}

export function visibleFieldIds(form: FormDefinition, values: Record<string, FieldValue>): Set<string> {
  return new Set(form.fields.filter((f) => computeVisibility(form, values).visible[f.id]).map((f) => f.id));
}
