import type { FieldDef, FieldValue, FormDefinition } from './types';
import { asArray, computeVisibility } from './visibility';

/** 单条拦截：机器可读 code + 中文原因 + 规则来源（用于差异回指） */
export interface Violation {
  fieldId: string;
  code:
    | 'required'
    | 'numberMin'
    | 'numberMax'
    | 'integer'
    | 'numberCompare'
    | 'dateWindow'
    | 'dateCompare'
    | 'dateDelta'
    | 'minCount'
    | 'maxCount'
    | 'exclusive'
    | 'mustCheck';
  message: string;
  /** 触发该条的规则描述，回指用 */
  ruleRef: string;
  /** 联动/比较涉及的另一字段（如有） */
  relatedFieldId?: string;
}

function dayIndex(iso: string): number {
  const [y, m, d] = iso.split('-').map(Number);
  return Date.UTC(y, m - 1, d) / 86_400_000;
}

function labelOf(form: FormDefinition, id: string): string {
  return form.fields.find((f) => f.id === id)?.label ?? id;
}

function validateField(form: FormDefinition, field: FieldDef, values: Record<string, FieldValue>): Violation[] {
  const value = values[field.id];
  const out: Violation[] = [];
  const push = (v: Omit<Violation, 'fieldId'>) => out.push({ fieldId: field.id, ...v });

  const empty =
    value === null || value === undefined || value === '' || (Array.isArray(value) && value.length === 0);

  if (empty) {
    push({ code: 'required', message: `「${field.label}」未填写`, ruleRef: '字段必填（可见时）' });
    return out;
  }

  const rule = field.rule;
  switch (rule.kind) {
    case 'number': {
      const n = value as number;
      if (typeof n !== 'number' || Number.isNaN(n)) {
        push({ code: 'required', message: `「${field.label}」不是有效数字`, ruleRef: 'number 类型' });
        break;
      }
      if (rule.integer && !Number.isInteger(n)) {
        push({ code: 'integer', message: `「${field.label}」必须为整数`, ruleRef: 'integer = true' });
      }
      if (rule.min !== undefined && n < rule.min) {
        push({
          code: 'numberMin',
          message: `「${field.label}」=${n}，小于下限 ${rule.min}`,
          ruleRef: `min = ${rule.min}`,
        });
      }
      if (rule.max !== undefined && n > rule.max) {
        push({
          code: 'numberMax',
          message: `「${field.label}」=${n}，超过上限 ${rule.max}`,
          ruleRef: `max = ${rule.max}`,
        });
      }
      if (rule.compare) {
        const other = values[rule.compare.fieldId];
        if (typeof other === 'number') {
          const opText: Record<string, string> = {
            gt: '严格大于',
            gte: '大于等于',
            lt: '严格小于',
            lte: '小于等于',
          };
          const ok =
            rule.compare.op === 'gt'
              ? n > other
              : rule.compare.op === 'gte'
                ? n >= other
                : rule.compare.op === 'lt'
                  ? n < other
                  : n <= other;
          if (!ok) {
            push({
              code: 'numberCompare',
              message: `「${field.label}」=${n}，需${opText[rule.compare.op]}「${labelOf(form, rule.compare.fieldId)}」=${other}`,
              ruleRef: `compare ${rule.compare.fieldId} ${rule.compare.op}`,
              relatedFieldId: rule.compare.fieldId,
            });
          }
        }
      }
      break;
    }
    case 'date': {
      const iso = value as string;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) {
        push({ code: 'required', message: `「${field.label}」日期格式应为 yyyy-mm-dd`, ruleRef: 'date 类型' });
        break;
      }
      const day = dayIndex(iso);
      if (rule.min && day < dayIndex(rule.min)) {
        push({
          code: 'dateWindow',
          message: `「${field.label}」=${iso}，早于最早允许日期 ${rule.min}`,
          ruleRef: `min = ${rule.min}`,
        });
      }
      if (rule.max && day > dayIndex(rule.max)) {
        push({
          code: 'dateWindow',
          message: `「${field.label}」=${iso}，晚于最晚允许日期 ${rule.max}`,
          ruleRef: `max = ${rule.max}`,
        });
      }
      if (rule.compare) {
        const otherIso = values[rule.compare.fieldId];
        if (typeof otherIso === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(otherIso)) {
          const otherDay = dayIndex(otherIso);
          const opText = { after: '晚于', onOrAfter: '不早于', before: '早于', onOrBefore: '不晚于' } as const;
          const ok =
            rule.compare.op === 'after'
              ? day > otherDay
              : rule.compare.op === 'onOrAfter'
                ? day >= otherDay
                : rule.compare.op === 'before'
                  ? day < otherDay
                  : day <= otherDay;
          if (!ok) {
            push({
              code: 'dateCompare',
              message: `「${field.label}」=${iso}，需${opText[rule.compare.op]}「${labelOf(form, rule.compare.fieldId)}」=${otherIso}`,
              ruleRef: `compare ${rule.compare.fieldId} ${rule.compare.op}`,
              relatedFieldId: rule.compare.fieldId,
            });
          }
        }
      }
      if (rule.minDeltaDays !== undefined && rule.compare) {
        const otherIso = values[rule.compare.fieldId];
        if (typeof otherIso === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(otherIso)) {
          const delta = day - dayIndex(otherIso);
          if (delta < rule.minDeltaDays) {
            push({
              code: 'dateDelta',
              message: `「${field.label}」与「${labelOf(form, rule.compare.fieldId)}」间隔 ${delta} 天，至少需 ${rule.minDeltaDays} 天`,
              ruleRef: `minDeltaDays = ${rule.minDeltaDays}`,
              relatedFieldId: rule.compare.fieldId,
            });
          }
        }
      }
      if (rule.maxDeltaDays !== undefined && rule.compare) {
        const otherIso = values[rule.compare.fieldId];
        if (typeof otherIso === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(otherIso)) {
          const delta = day - dayIndex(otherIso);
          if (delta > rule.maxDeltaDays) {
            push({
              code: 'dateDelta',
              message: `「${field.label}」与「${labelOf(form, rule.compare.fieldId)}」间隔 ${delta} 天，最多允许 ${rule.maxDeltaDays} 天`,
              ruleRef: `maxDeltaDays = ${rule.maxDeltaDays}`,
              relatedFieldId: rule.compare.fieldId,
            });
          }
        }
      }
      break;
    }
    case 'checkboxGroup': {
      const selected = asArray(value);
      if (rule.minCount !== undefined && selected.length < rule.minCount) {
        push({
          code: 'minCount',
          message: `「${field.label}」至少勾选 ${rule.minCount} 项，当前 ${selected.length} 项`,
          ruleRef: `minCount = ${rule.minCount}`,
        });
      }
      if (rule.maxCount !== undefined && selected.length > rule.maxCount) {
        push({
          code: 'maxCount',
          message: `「${field.label}」最多勾选 ${rule.maxCount} 项，当前 ${selected.length} 项`,
          ruleRef: `maxCount = ${rule.maxCount}`,
        });
      }
      for (const group of rule.exclusive ?? []) {
        const hit = group.filter((v) => selected.includes(v));
        if (hit.length >= 2) {
          const names = hit.map((v) => rule.options.find((o) => o.value === v)?.label ?? v).join('、');
          push({
            code: 'exclusive',
            message: `「${field.label}」中互斥项被同时勾选：${names}`,
            ruleRef: `exclusive 组 [${group.join(', ')}]`,
          });
        }
      }
      break;
    }
    case 'singleCheckbox': {
      if (rule.mustBeChecked && value !== true) {
        push({
          code: 'mustCheck',
          message: `「${field.label}」必须勾选`,
          ruleRef: 'mustBeChecked = true',
        });
      }
      break;
    }
  }
  return out;
}

export interface FormEvaluation {
  visible: Record<string, boolean>;
  violations: Violation[];
  /** 每个字段的拦截原因（含可见字段） */
  violationsByField: Record<string, Violation[]>;
  /** 字段被隐藏时，挡住它的条件描述 */
  hiddenReasonByField: Record<string, string | undefined>;
}

/** 对整表求值：只校验当前可见字段 */
export function evaluateForm(form: FormDefinition, values: Record<string, FieldValue>): FormEvaluation {
  const { visible, blockedBy } = computeVisibility(form, values);
  const violations: Violation[] = [];
  const hiddenReasonByField: Record<string, string | undefined> = {};

  for (const field of form.fields) {
    if (!visible[field.id]) {
      hiddenReasonByField[field.id] = blockedBy[field.id] ? describeCondition(blockedBy[field.id]!, form) : undefined;
      continue;
    }
    violations.push(...validateField(form, field, values));
  }
  const violationsByField: Record<string, Violation[]> = {};
  for (const v of violations) {
    (violationsByField[v.fieldId] ??= []).push(v);
  }
  return { visible, violations, violationsByField, hiddenReasonByField };
}

/** 分段门槛：某段可见字段全部通过才允许进入下一段 */
export function sectionGate(form: FormDefinition, values: Record<string, FieldValue>, section: number) {
  const evalResult = evaluateForm(form, values);
  const sectionFields = new Set(form.fields.filter((f) => f.section === section).map((f) => f.id));
  const blocking = evalResult.violations.filter((v) => sectionFields.has(v.fieldId));
  return {
    section,
    canProceed: blocking.length === 0,
    blocking,
    evaluation: evalResult,
  };
}

/** 把条件翻译成中文，用于"被拦原因回指触发条件" */
export function describeCondition(cond: import('./types').VisibilityCondition, form: FormDefinition): string {
  const lbl = (id: string) => labelOf(form, id);
  if ('all' in cond) return cond.all.map((c) => describeCondition(c, form)).join(' 且 ');
  if ('any' in cond) return cond.any.map((c) => describeCondition(c, form)).join(' 或 ');
  if ('not' in cond) return `并非（${describeCondition(cond.not, form)}）`;
  if ('equals' in cond) return `「${lbl(cond.equals.fieldId)}」等于 ${String(cond.equals.value)}`;
  if ('in' in cond) return `「${lbl(cond.in.fieldId)}」属于 [${cond.in.values.map(String).join(', ')}]`;
  if ('greaterThan' in cond) return `「${lbl(cond.greaterThan.fieldId)}」大于 ${cond.greaterThan.value}`;
  if ('checked' in cond) return `「${lbl(cond.checked.fieldId)}」已勾选`;
  if ('selected' in cond)
    return `「${lbl(cond.selected.fieldId)}」勾选了 [${cond.selected.values.join(', ')}]`;
  return '条件不成立';
}
