export const LANGUAGE_CODES = ['zh-CN', 'en-US', 'ru-RU'] as const;
export type LanguageCode = (typeof LANGUAGE_CODES)[number];

export type PluralCategory = 'zero' | 'one' | 'two' | 'few' | 'many' | 'other';

export type SampleField = 'name' | 'count' | 'address';

export interface LanguageMeta {
  code: LanguageCode;
  label: string;
  englishLabel: string;
  short: string;
}

export interface PlaceholderDef {
  id: string;
  label: string;
  required: boolean;
  kind: 'text' | 'number' | 'address';
  sampleField: SampleField;
  hint: string;
  /** Text shown when the sample has no value (empty address, blank name). */
  fallback: Record<LanguageCode, string>;
}

export interface Variant {
  category: PluralCategory;
  template: string;
}

export interface MessageDef {
  id: string;
  title: string;
  blurb: string;
  plural: boolean;
  placeholders: PlaceholderDef[];
  variants: Record<LanguageCode, Variant[]>;
}

export interface SampleValues {
  name: string;
  count: number;
  address: string;
}

export interface SamplePreset {
  id: string;
  label: string;
  note: string;
  values: SampleValues;
}

export type Severity = 'error' | 'warning' | 'info';

export interface TemplateIssue {
  severity: Severity;
  code: string;
  message: string;
  slotId?: string;
}

export interface PendingField {
  field: SampleField;
  raw: unknown;
  message: string;
}
