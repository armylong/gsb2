/**
 * 表单定义的领域模型。
 * 两版表单共用同一套 schema：字段以稳定 id 对齐，改名只改 label。
 */

export type FieldType = 'number' | 'date' | 'checkboxGroup' | 'singleCheckbox';

/** 数字字段约束（含跨字段比较） */
export interface NumberRule {
  kind: 'number';
  min?: number;
  max?: number;
  integer?: boolean;
  /** 必须严格大于 / 大于等于 / 小于 / 小于等于 另一字段当前值 */
  compare?: {
    fieldId: string;
    op: 'gt' | 'gte' | 'lt' | 'lte';
  };
}

/** 日期字段约束（含日期窗口、与另一日期字段的先后关系） */
export interface DateRule {
  kind: 'date';
  /** 闭区间，ISO yyyy-mm-dd */
  min?: string;
  max?: string;
  /** 与另一日期字段比较；minDelta/maxDelta 为天数差（含端点） */
  compare?: {
    fieldId: string;
    op: 'after' | 'onOrAfter' | 'before' | 'onOrBefore';
  };
  minDeltaDays?: number;
  maxDeltaDays?: number;
}

/** 复选组：可选项、最少/最多勾选数、互斥项 */
export interface CheckboxGroupRule {
  kind: 'checkboxGroup';
  options: Array<{ value: string; label: string }>;
  minCount?: number;
  maxCount?: number;
  /** 互斥：values 中任意两项不能同时勾选（用于"其他/以上都不"这类） */
  exclusive?: string[][];
}

export interface SingleCheckboxRule {
  kind: 'singleCheckbox';
  /** 勾选时视为通过的语义说明，仅展示用 */
  mustBeChecked?: boolean;
}

export type FieldRule = NumberRule | DateRule | CheckboxGroupRule | SingleCheckboxRule;

/** 显隐条件：引用其他字段的当前有效值 */
export type VisibilityCondition =
  | { all: VisibilityCondition[] }
  | { any: VisibilityCondition[] }
  | { not: VisibilityCondition }
  | { equals: { fieldId: string; value: FieldValue } }
  | { in: { fieldId: string; values: FieldValue[] } }
  | { greaterThan: { fieldId: string; value: number } }
  | { checked: { fieldId: string } }
  | { selected: { fieldId: string; values: string[] } };

/** 字段隐藏后其值的处置策略，由表单定义决定 */
export type HiddenValuePolicy = 'keep' | 'clear';

export interface FieldDef {
  /** 跨版本稳定标识，对齐与数据迁移都靠它 */
  id: string;
  /** 展示名，允许版本间修改 */
  label: string;
  type: FieldType;
  rule: FieldRule;
  /** 不写 visibleWhen 时恒可见 */
  visibleWhen?: VisibilityCondition;
  hiddenValuePolicy?: HiddenValuePolicy;
  defaultValue: FieldValue;
  /** 分段：从 1 开始 */
  section: number;
  helpText?: string;
}

export type FieldValue = number | string | boolean | string[] | null;

export interface FormSection {
  index: number;
  title: string;
}

export interface FormDefinition {
  versionId: string;
  versionLabel: string;
  sections: FormSection[];
  fields: FieldDef[];
}

/** 一次试填的原始值：fieldId -> 值（含已隐藏字段的值，便于检查保留/清空） */
export type FormValues = Record<string, FieldValue>;
