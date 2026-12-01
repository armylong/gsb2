import type {
  LanguageCode,
  MessageDef,
  PluralCategory,
  SampleField,
  SampleValues,
  TemplateIssue,
  Variant,
} from '../types';
import {
  CATEGORY_LABELS,
  PLURAL_CATEGORIES,
  isUsableVariant,
  reachableCategories,
  findVariant,
  pluralCategory,
  resolveVariant,
  type ResolvedVariant,
} from './plural';

export interface TextToken {
  type: 'text';
  value: string;
  start: number;
  end: number;
}

export interface SlotToken {
  type: 'slot';
  name: string;
  raw: string;
  start: number;
  end: number;
}

export type Token = TextToken | SlotToken;

const SLOT_NAME = /^[A-Za-z][A-Za-z0-9_]*$/;

/**
 * Tokens use `{slot}`. `{{` and `}}` render a literal brace. Any brace pair
 * whose content is not a bare identifier name (e.g. `{a, b}`) is literal
 * text, so ordinary prose and parentheses survive untouched.
 */
export function tokenize(template: string): Token[] {
  const tokens: Token[] = [];
  let buffer = '';
  let bufferStart = 0;
  let index = 0;

  const flush = (end: number) => {
    if (buffer.length > 0) {
      tokens.push({ type: 'text', value: buffer, start: bufferStart, end });
      buffer = '';
    }
  };

  while (index < template.length) {
    const char = template[index];

    if (char === '{' && template[index + 1] === '{') {
      if (buffer.length === 0) bufferStart = index;
      buffer += '{';
      index += 2;
      continue;
    }
    if (char === '}' && template[index + 1] === '}') {
      if (buffer.length === 0) bufferStart = index;
      buffer += '}';
      index += 2;
      continue;
    }
    if (char === '{') {
      const close = template.indexOf('}', index + 1);
      if (close !== -1) {
        const inner = template.slice(index + 1, close).trim();
        if (SLOT_NAME.test(inner)) {
          flush(index);
          tokens.push({
            type: 'slot',
            name: inner,
            raw: template.slice(index, close + 1),
            start: index,
            end: close + 1,
          });
          index = close + 1;
          continue;
        }
        if (buffer.length === 0) bufferStart = index;
        buffer += template.slice(index, close + 1);
        index = close + 1;
        continue;
      }
    }
    if (buffer.length === 0) bufferStart = index;
    buffer += char;
    index += 1;
  }

  flush(template.length);
  return tokens;
}

export function slotTokens(template: string): SlotToken[] {
  return tokenize(template).filter((token): token is SlotToken => token.type === 'slot');
}

export function slotUsage(template: string): Map<string, number> {
  const usage = new Map<string, number>();
  for (const slot of slotTokens(template)) {
    usage.set(slot.name, (usage.get(slot.name) ?? 0) + 1);
  }
  return usage;
}

export interface VariantCheck {
  variant: Variant;
  issues: TemplateIssue[];
  usage: { id: string; count: number }[];
  unknownSlots: string[];
  isEmpty: boolean;
}

export function validateVariant(message: MessageDef, variant: Variant): VariantCheck {
  const declared = new Map(message.placeholders.map((placeholder) => [placeholder.id, placeholder]));
  const usage = slotUsage(variant.template);
  const issues: TemplateIssue[] = [];
  const unknownSlots: string[] = [];
  const isEmpty = variant.template.trim().length === 0;

  for (const [name, count] of usage) {
    if (!declared.has(name)) {
      unknownSlots.push(name);
      issues.push({
        severity: 'error',
        code: 'UNKNOWN_SLOT',
        message: `未约定的替换位 {${name}}（出现 ${count} 次），预览会按字面输出。`,
        slotId: name,
      });
    }
  }

  for (const placeholder of message.placeholders) {
    const count = usage.get(placeholder.id) ?? 0;
    if (count === 0) {
      issues.push({
        severity: placeholder.required ? 'error' : 'warning',
        code: placeholder.required ? 'MISSING_REQUIRED_SLOT' : 'MISSING_OPTIONAL_SLOT',
        message: `本地稿没有使用 {${placeholder.id}}（${placeholder.label}）${
          placeholder.required ? '，该字段按约定必须有。' : '，预览中不会出现这段补充信息。'
        }`,
        slotId: placeholder.id,
      });
    }
  }

  return {
    variant,
    issues,
    usage: message.placeholders
      .map((placeholder) => ({ id: placeholder.id, count: usage.get(placeholder.id) ?? 0 }))
      .filter((entry) => entry.count > 0),
    unknownSlots,
    isEmpty,
  };
}

export interface RenderRun {
  kind: 'text' | 'slot' | 'default' | 'unknown';
  text: string;
  placeholderId?: string;
  noteIndex?: number;
}

export interface RenderNote {
  index: number;
  tone: 'default' | 'unknown';
  title: string;
  detail: string;
}

export interface RenderedMessage {
  runs: RenderRun[];
  resolved: ResolvedVariant;
  notes: RenderNote[];
  defaultSlots: string[];
  unknownSlots: string[];
}

function formatSlotValue(
  language: LanguageCode,
  field: SampleField,
  values: SampleValues,
): string | null {
  if (field === 'count') {
    return new Intl.NumberFormat(language).format(values.count);
  }
  if (field === 'name') {
    const trimmed = values.name.trim();
    return trimmed.length > 0 ? trimmed : null;
  }
  const trimmed = values.address.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function renderMessage(
  message: MessageDef,
  language: LanguageCode,
  values: SampleValues,
): RenderedMessage {
  const resolved = resolveVariant(message, language, values.count);
  const rendered = renderTemplate(message, resolved.sourceLanguage ?? language, resolved.template, values);
  const notes = [...rendered.notes];
  if (resolved.fallbackNote) {
    notes.push({
      index: notes.length + 1,
      tone: 'default',
      title: '正文版本发生回退',
      detail: resolved.fallbackNote,
    });
  }
  return { ...rendered, resolved, notes };
}

export function renderTemplate(
  message: MessageDef,
  language: LanguageCode,
  template: string,
  values: SampleValues,
): RenderedMessage {
  const declared = new Map(message.placeholders.map((placeholder) => [placeholder.id, placeholder]));
  const runLanguage = language;
  const tokens = tokenize(template);
  const runs: RenderRun[] = [];
  const notes: RenderNote[] = [];
  const defaultSlots: string[] = [];
  const unknownSlots: string[] = [];
  const noteIndexByKey = new Map<string, number>();

  for (const token of tokens) {
    if (token.type === 'text') {
      runs.push({ kind: 'text', text: token.value });
      continue;
    }

    const placeholder = declared.get(token.name);
    if (!placeholder) {
      if (!unknownSlots.includes(token.name)) unknownSlots.push(token.name);
      const key = `unknown:${token.name}`;
      let noteIndex = noteIndexByKey.get(key);
      if (noteIndex === undefined) {
        noteIndex = notes.length + 1;
        noteIndexByKey.set(key, noteIndex);
        notes.push({
          index: noteIndex,
          tone: 'unknown',
          title: `未约定的替换位 {${token.name}}`,
          detail: '消息约定里没有这个名字，无法取值，因此按字面原样显示。请对照编辑页的检查结果修正。',
        });
      }
      runs.push({ kind: 'unknown', text: token.raw, noteIndex, placeholderId: token.name });
      continue;
    }

    const rawValue = formatSlotValue(runLanguage, placeholder.sampleField, values);
    if (rawValue !== null) {
      runs.push({ kind: 'slot', text: rawValue, placeholderId: placeholder.id });
      continue;
    }

    const fallback = placeholder.fallback[runLanguage] ?? placeholder.fallback['zh-CN'] ?? '';
    if (!defaultSlots.includes(placeholder.id)) defaultSlots.push(placeholder.id);
    const key = `default:${placeholder.id}`;
    let noteIndex = noteIndexByKey.get(key);
    if (noteIndex === undefined) {
      noteIndex = notes.length + 1;
      noteIndexByKey.set(key, noteIndex);
      const fieldLabel =
        placeholder.sampleField === 'address' ? '补充地址' : placeholder.sampleField === 'name' ? '姓名' : '数量';
      notes.push({
        index: noteIndex,
        tone: 'default',
        title: `${fieldLabel}为空，使用缺省文本`,
        detail: `{${placeholder.id}} 没有可用的样例值，按${languageLabelForNote(runLanguage)}缺省显示「${fallback}」。`,
      });
    }
    runs.push({
      kind: 'default',
      text: fallback,
      placeholderId: placeholder.id,
      noteIndex,
    });
  }

  return {
    runs,
    resolved: {
      requestedCategory: 'other',
      category: null,
      template,
      source: 'exact',
      sourceLanguage: language,
      fallbackNote: null,
    },
    notes,
    defaultSlots,
    unknownSlots,
  };
}

function languageLabelForNote(language: LanguageCode): string {
  if (language === 'en-US') return '英文';
  if (language === 'ru-RU') return '俄文';
  return '简体中文';
}

export interface UndeclaredSlot {
  id: string;
  languages: LanguageCode[];
  categories: string[];
  occurrences: number;
}

export function collectUndeclaredSlots(message: MessageDef): UndeclaredSlot[] {
  const map = new Map<string, UndeclaredSlot>();
  for (const language of Object.keys(PLURAL_CATEGORIES) as LanguageCode[]) {
    for (const variant of message.variants[language] ?? []) {
      const check = validateVariant(message, variant);
      for (const name of check.unknownSlots) {
        const entry = map.get(name) ?? { id: name, languages: [], categories: [], occurrences: 0 };
        if (!entry.languages.includes(language)) entry.languages.push(language);
        const category = `${language}:${variant.category}`;
        if (!entry.categories.includes(category)) entry.categories.push(category);
        entry.occurrences += slotUsage(variant.template).get(name) ?? 0;
        map.set(name, entry);
      }
    }
  }
  return Array.from(map.values());
}

export interface AuditVariantRow {
  category: PluralCategory;
  reachable: boolean;
  representative: number | null;
  counts: number[];
  rangeCount: number;
  variant: Variant | null;
  check: VariantCheck | null;
  resolved: ResolvedVariant;
  issues: TemplateIssue[];
  impact: 'ok' | 'warning' | 'error';
}

export interface AuditLanguageReport {
  language: LanguageCode;
  rows: AuditVariantRow[];
  errors: number;
  warnings: number;
  checked: number;
  countsCovered: number;
}

export interface AuditMessageReport {
  message: MessageDef;
  languages: AuditLanguageReport[];
  errors: number;
  warnings: number;
  checked: number;
}

const BOUNDARY_COUNTS = [0, 1, 2, 3, 4, 5, 10, 11, 12, 13, 14, 21, 22, 25, 100, 101, 111, 999];
const COVER_MAX = 999;

const PREFERRED_COUNT: Record<PluralCategory, number> = {
  zero: 0,
  one: 1,
  two: 2,
  few: 3,
  many: 5,
  other: 2,
};

export function representativeCount(language: LanguageCode, category: PluralCategory): number | null {
  const preferred = PREFERRED_COUNT[category];
  if (pluralCategory(language, preferred) === category) return preferred;
  for (let count = 0; count <= COVER_MAX; count += 1) {
    if (pluralCategory(language, count) === category) return count;
  }
  return null;
}

export function auditMessage(message: MessageDef): AuditMessageReport {
  const languages = Object.keys(PLURAL_CATEGORIES) as LanguageCode[];

  const reports: AuditLanguageReport[] = languages.map((language) => {
    const expected = message.plural ? reachableCategories(language) : (['other'] as PluralCategory[]);
    const variants = message.variants[language] ?? [];
    const actual = variants.map((variant) => variant.category);
    const allCategories = Array.from(new Set([...expected, ...actual]));
    const ordered = (['zero', 'one', 'two', 'few', 'many', 'other'] as PluralCategory[]).filter((category) =>
      allCategories.includes(category),
    );
    const rangeByCategory = new Map<PluralCategory, number[]>();
    for (let count = 0; count <= COVER_MAX; count += 1) {
      const category = message.plural ? pluralCategory(language, count) : 'other';
      const list = rangeByCategory.get(category) ?? [];
      list.push(count);
      rangeByCategory.set(category, list);
    }

    const rows: AuditVariantRow[] = ordered.map((category) => {
      const variant = findVariant(variants, category) ?? null;
      const check = variant ? validateVariant(message, variant) : null;
      const reachable = expected.includes(category);
      const representative = message.plural ? representativeCount(language, category) : null;
      const counts = message.plural
        ? BOUNDARY_COUNTS.filter((count) => pluralCategory(language, count) === category)
        : [];
      const rangeCount = rangeByCategory.get(category)?.length ?? 0;
      const resolved = resolveVariant(message, language, representative ?? 2);
      const issues: TemplateIssue[] = check ? [...check.issues] : [];

      if (!variant) {
        issues.push({
          severity: reachable ? 'error' : 'warning',
          code: 'MISSING_VARIANT',
          message: reachable
            ? `会被数量命中的 ${CATEGORY_LABELS[category]} 版本不存在；预览只能回退。`
            : `本地稿没有 ${CATEGORY_LABELS[category]} 版本（整数数量不会命中）。`,
        });
      } else if (!isUsableVariant(variant) && reachable) {
        issues.push({
          severity: 'error',
          code: 'EMPTY_REACHABLE_VARIANT',
          message: `${CATEGORY_LABELS[category]} 会被数量命中，但正文为空。`,
        });
      } else if (!isUsableVariant(variant)) {
        issues.push({
          severity: 'warning',
          code: 'EMPTY_FALLBACK_VARIANT',
          message: `${CATEGORY_LABELS[category]} 整数数量不命中；作为兜底时仍为空。`,
        });
      }

      if (reachable && variant && isUsableVariant(variant) && resolved.source !== 'exact') {
        issues.push({
          severity: 'error',
          code: 'RESOLUTION_FALLBACK',
          message: `实际预览没有使用本地版本：${resolved.fallbackNote ?? '发生回退'}`,
        });
      }

      const hasError = issues.some((issue) => issue.severity === 'error');
      const hasWarning = issues.some((issue) => issue.severity === 'warning');
      return {
        category,
        reachable,
        representative,
        counts,
        rangeCount,
        variant,
        check,
        resolved,
        issues,
        impact: hasError ? 'error' : hasWarning ? 'warning' : 'ok',
      };
    });

    return {
      language,
      rows,
      errors: rows.filter((row) => row.impact === 'error').length,
      warnings: rows.filter((row) => row.impact === 'warning').length,
      checked: rows.length,
      countsCovered: message.plural ? COVER_MAX + 1 : 1,
    };
  });

  return {
    message,
    languages: reports,
    errors: reports.reduce((sum, report) => sum + report.errors, 0),
    warnings: reports.reduce((sum, report) => sum + report.warnings, 0),
    checked: reports.reduce((sum, report) => sum + report.checked, 0),
  };
}
