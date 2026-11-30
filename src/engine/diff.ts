import type { FieldDef, FieldValue, FormDefinition } from './types';
import { evaluateForm, sectionGate, type Violation } from './validation';

export type FieldChangeKind =
  | 'labelRenamed'
  | 'ruleChanged'
  | 'visibilityChanged'
  | 'hiddenPolicyChanged'
  | 'defaultChanged'
  | 'sectionMoved'
  | 'removed'
  | 'added';

export const FIELD_CHANGE_LABEL: Record<FieldChangeKind, string> = {
  labelRenamed: '改名',
  ruleChanged: '规则变更',
  visibilityChanged: '显隐条件变更',
  hiddenPolicyChanged: '隐藏值策略变更',
  defaultChanged: '默认值变更',
  sectionMoved: '分段迁移',
  removed: '本版移除',
  added: '本版新增',
};

export interface FieldDiff {
  id: string;
  v1Field?: FieldDef;
  v2Field?: FieldDef;
  changes: FieldChangeKind[];
  /** 规则文本对比，逐条列出 */
  ruleTextV1?: string;
  ruleTextV2?: string;
}

export interface TrialRunResult {
  versionId: string;
  visible: Record<string, boolean>;
  violations: Violation[];
  canProceedBySection: Record<number, boolean>;
  defaultsApplied: string[];
}

/** 以稳定 id 对齐两版字段（改名不影响对齐） */
export function alignFields(v1: FormDefinition, v2: FormDefinition): FieldDiff[] {
  const map1 = new Map(v1.fields.map((f) => [f.id, f]));
  const map2 = new Map(v2.fields.map((f) => [f.id, f]));
  const ids = [...new Set([...map1.keys(), ...map2.keys()])];

  return ids.map((id) => {
    const a = map1.get(id);
    const b = map2.get(id);
    const changes: FieldChangeKind[] = [];
    if (!a && b) changes.push('added');
    if (a && !b) changes.push('removed');
    if (a && b) {
      if (a.label !== b.label) changes.push('labelRenamed');
      if (JSON.stringify(a.rule) !== JSON.stringify(b.rule)) changes.push('ruleChanged');
      if (JSON.stringify(a.visibleWhen ?? null) !== JSON.stringify(b.visibleWhen ?? null))
        changes.push('visibilityChanged');
      if ((a.hiddenValuePolicy ?? 'keep') !== (b.hiddenValuePolicy ?? 'keep'))
        changes.push('hiddenPolicyChanged');
      if (JSON.stringify(a.defaultValue) !== JSON.stringify(b.defaultValue)) changes.push('defaultChanged');
      if (a.section !== b.section) changes.push('sectionMoved');
    }
    return {
      id,
      v1Field: a,
      v2Field: b,
      changes,
      ruleTextV1: a ? ruleToText(a) : undefined,
      ruleTextV2: b ? ruleToText(b) : undefined,
    };
  });
}

export function ruleToText(f: FieldDef): string {
  const r = f.rule;
  switch (r.kind) {
    case 'number': {
      const parts: string[] = [];
      if (r.min !== undefined) parts.push(`min=${r.min}`);
      if (r.max !== undefined) parts.push(`max=${r.max}`);
      if (r.integer) parts.push('整数');
      if (r.compare) parts.push(`${r.compare.op} ${r.compare.fieldId}`);
      return parts.join('，') || '数字';
    }
    case 'date': {
      const parts: string[] = [];
      if (r.min) parts.push(`>=${r.min}`);
      if (r.max) parts.push(`<=${r.max}`);
      if (r.compare) parts.push(`${r.compare.op} ${r.compare.fieldId}`);
      if (r.minDeltaDays !== undefined) parts.push(`间隔≥${r.minDeltaDays}天`);
      if (r.maxDeltaDays !== undefined) parts.push(`间隔≤${r.maxDeltaDays}天`);
      return parts.join('，') || '日期';
    }
    case 'checkboxGroup': {
      const parts: string[] = [];
      if (r.minCount !== undefined) parts.push(`至少${r.minCount}项`);
      if (r.maxCount !== undefined) parts.push(`最多${r.maxCount}项`);
      if (r.exclusive?.length) parts.push(`互斥${r.exclusive.length}组`);
      return parts.join('，') || '复选组';
    }
    case 'singleCheckbox':
      return r.mustBeChecked ? '必须勾选' : '单复选';
  }
}

/** 同一组输入分别跑两版，返回各自可见性、拦截原因和分段门槛 */
export function runTrialOnBoth(
  v1: FormDefinition,
  v2: FormDefinition,
  values: Record<string, FieldValue>,
): { v1: TrialRunResult; v2: TrialRunResult } {
  return {
    v1: runOne(v1, values),
    v2: runOne(v2, values),
  };
}

export function runOne(form: FormDefinition, values: Record<string, FieldValue>): TrialRunResult {
  const evaluation = evaluateForm(form, values);
  const canProceedBySection: Record<number, boolean> = {};
  for (const s of form.sections) {
    canProceedBySection[s.index] = sectionGate(form, values, s.index).canProceed;
  }
  const defaultsApplied = form.fields
    .filter((f) => !(f.id in values) || values[f.id] === undefined)
    .map((f) => f.id);
  return {
    versionId: form.versionId,
    visible: evaluation.visible,
    violations: evaluation.violations,
    canProceedBySection,
    defaultsApplied,
  };
}

export interface CrossVersionConflict {
  fieldId: string;
  label: string;
  v1Violations: Violation[];
  v2Violations: Violation[];
  /** 触发冲突的规则差异（回指） */
  diff: FieldDiff | undefined;
}

/**
 * 两版结果冲突：同一字段在一版通过、另一版被拦。
 * 这是"旧表单能继续、改完走不到下一页"的直接定位。
 */
export function findConflicts(
  v1: FormDefinition,
  v2: FormDefinition,
  values: Record<string, FieldValue>,
): CrossVersionConflict[] {
  const run = runTrialOnBoth(v1, v2, values);
  const diffs = new Map(alignFields(v1, v2).map((d) => [d.id, d]));
  const ids = new Set([...run.v1.violations.map((x) => x.fieldId), ...run.v2.violations.map((x) => x.fieldId)]);
  const out: CrossVersionConflict[] = [];
  for (const id of ids) {
    const a = run.v1.violations.filter((x) => x.fieldId === id);
    const b = run.v2.violations.filter((x) => x.fieldId === id);
    if (a.length === 0 || b.length === 0) {
      const field = v2.fields.find((f) => f.id === id) ?? v1.fields.find((f) => f.id === id);
      out.push({
        fieldId: id,
        label: field?.label ?? id,
        v1Violations: a,
        v2Violations: b,
        diff: diffs.get(id),
      });
    }
  }
  return out;
}
