import type { FieldDef, FieldValue, FormDefinition } from './types';
import { computeVisibility } from './visibility';

export interface HiddenPolicyEvent {
  fieldId: string;
  action: 'kept' | 'cleared';
  policy: 'keep' | 'clear';
  /** 清空前的旧值，便于在界面上检查切换前后 */
  previousValue: FieldValue;
}

/**
 * 依据表单定义应用隐藏值策略。
 * storedValues 是当前运行态的唯一真源（含隐藏字段上一轮的处置结果）；
 * patch 是本次编辑的字段补丁。合并后对比显隐变化：
 *  - 可见 -> 隐藏：按 hiddenValuePolicy 保留或清空
 *  - 隐藏 -> 可见：不做任何注入，clear 策略的字段保持已清空的默认值
 */
export function applyHiddenValuePolicy(
  form: FormDefinition,
  storedValues: Record<string, FieldValue>,
  patch: Record<string, FieldValue> = {},
  prevVisible?: Record<string, boolean>,
): { values: Record<string, FieldValue>; events: HiddenPolicyEvent[]; visible: Record<string, boolean> } {
  const before = prevVisible ?? computeVisibility(form, storedValues).visible;
  const candidate: Record<string, FieldValue> = { ...storedValues, ...patch };
  const { visible } = computeVisibility(form, candidate);
  const next: Record<string, FieldValue> = { ...candidate };
  const events: HiddenPolicyEvent[] = [];

  for (const field of form.fields) {
    const wasVisible = before[field.id] ?? true;
    const isVisible = visible[field.id];
    if (wasVisible && !isVisible) {
      const policy: 'keep' | 'clear' = field.hiddenValuePolicy ?? 'keep';
      const previousValue = storedValues[field.id] ?? field.defaultValue;
      if (policy === 'clear') {
        next[field.id] = cloneValue(field.defaultValue);
        events.push({ fieldId: field.id, action: 'cleared', policy, previousValue });
      } else {
        // 保留：以存储值为准，补丁不应该改动一个正在隐藏的字段
        next[field.id] = cloneValue(previousValue);
        events.push({ fieldId: field.id, action: 'kept', policy, previousValue });
      }
    }
  }
  return { values: next, events, visible };
}

function cloneValue(v: FieldValue): FieldValue {
  return Array.isArray(v) ? [...v] : v;
}

/** 字段当前生效值（隐藏保留时仍可取到旧值） */
export function effectiveValue(field: FieldDef, values: Record<string, FieldValue>): FieldValue {
  return field.id in values ? values[field.id] : field.defaultValue;
}
