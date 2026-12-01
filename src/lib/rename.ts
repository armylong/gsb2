import type { LanguageCode, MessageDef, PluralCategory } from '../types';
import { PLURAL_CATEGORIES } from './plural';
import { tokenize, slotUsage } from './template';

export interface RenameOccurrence {
  language: LanguageCode;
  category: PluralCategory;
  count: number;
  snippet: string;
}

export type RenameConflictReason = 'target-present';

export interface RenameImpact {
  key: string;
  language: LanguageCode;
  category: PluralCategory;
  oldCount: number;
  newCount: number;
  snippet: string;
  conflict: RenameConflictReason | null;
}

export interface RenamePlan {
  oldId: string;
  newId: string;
  validName: boolean;
  valid: boolean;
  blockers: string[];
  impacts: RenameImpact[];
  autoKeys: string[];
  conflictKeys: string[];
  occurrences: RenameOccurrence[];
  unchangedLanguages: LanguageCode[];
}

const IDENTIFIER = /^[A-Za-z][A-Za-z0-9_]*$/;

export function variantKey(language: LanguageCode, category: PluralCategory): string {
  return `${language}:${category}`;
}

function snippetAround(template: string, slotName: string): string {
  const token = `{${slotName}}`;
  const index = template.indexOf(token);
  if (index === -1) return template.slice(0, 48);
  const start = Math.max(0, index - 18);
  const end = Math.min(template.length, index + token.length + 18);
  return `${start > 0 ? '…' : ''}${template.slice(start, end)}${end < template.length ? '…' : ''}`;
}

export function analyzeRename(message: MessageDef, oldId: string, newId: string): RenamePlan {
  const trimmed = newId.trim();
  const blockers: string[] = [];
  const validName = IDENTIFIER.test(trimmed);
  if (!validName) {
    blockers.push('新替换位只能是英文字母开头的字母、数字、下划线组合，例如 {venueName}。');
  }
  if (trimmed === oldId) {
    blockers.push('新旧名字相同，没有需要执行的改动。');
  }
  const oldPlaceholder = message.placeholders.find((placeholder) => placeholder.id === oldId);
  if (oldPlaceholder && trimmed !== oldId && message.placeholders.some((item) => item.id === trimmed)) {
    blockers.push(
      `{${oldId}} 和 {${trimmed}} 都是消息约定里的独立字段；把两个已声明字段合并会改变取值来源，请换一个未占用的名字。`,
    );
  }

  const impacts: RenameImpact[] = [];
  const occurrences: RenameOccurrence[] = [];
  const unchangedLanguages: LanguageCode[] = [];

  for (const language of Object.keys(PLURAL_CATEGORIES) as LanguageCode[]) {
    const variants = message.variants[language] ?? [];
    let languageHasOld = false;
    for (const variant of variants) {
      const usage = slotUsage(variant.template);
      const oldCount = usage.get(oldId) ?? 0;
      if (oldCount > 0) {
        languageHasOld = true;
        const conflict: RenameConflictReason | null =
          (usage.get(trimmed) ?? 0) > 0 ? 'target-present' : null;
        const impact: RenameImpact = {
          key: variantKey(language, variant.category),
          language,
          category: variant.category,
          oldCount,
          newCount: usage.get(trimmed) ?? 0,
          snippet: snippetAround(variant.template, oldId),
          conflict,
        };
        impacts.push(impact);
        occurrences.push({
          language,
          category: variant.category,
          count: oldCount,
          snippet: impact.snippet,
        });
      }
    }
    if (!languageHasOld) unchangedLanguages.push(language);
  }

  const autoKeys = impacts.filter((impact) => impact.conflict === null).map((impact) => impact.key);
  const conflictKeys = impacts.filter((impact) => impact.conflict !== null).map((impact) => impact.key);

  return {
    oldId,
    newId: trimmed,
    validName,
    valid: blockers.length === 0,
    blockers,
    impacts,
    autoKeys,
    conflictKeys,
    occurrences,
    unchangedLanguages,
  };
}

/** Replace only real `{slot}` tokens; literal braces and prose are preserved byte-for-byte. */
export function replaceSlotName(template: string, oldId: string, newId: string): string {
  let output = '';
  let cursor = 0;
  for (const token of tokenize(template)) {
    if (token.type !== 'slot') continue;
    output += template.slice(cursor, token.start);
    output += token.name === oldId ? `{${newId}}` : token.raw;
    cursor = token.end;
  }
  output += template.slice(cursor);
  return output;
}

export interface ApplyRenameOptions {
  /** Conflict variant keys the human explicitly confirmed. */
  confirmedKeys: string[];
}

export interface ApplyRenameResult {
  message: MessageDef;
  changed: string[];
  skipped: string[];
}

export function applyRename(
  message: MessageDef,
  plan: RenamePlan,
  options: ApplyRenameOptions,
): ApplyRenameResult {
  if (!plan.valid) {
    return { message, changed: [], skipped: plan.impacts.map((impact) => impact.key) };
  }
  const confirmed = new Set(options.confirmedKeys);
  const changed: string[] = [];
  const skipped: string[] = [];
  const variants = {} as MessageDef['variants'];

  for (const language of Object.keys(PLURAL_CATEGORIES) as LanguageCode[]) {
    variants[language] = (message.variants[language] ?? []).map((variant) => {
      const key = variantKey(language, variant.category);
      const impact = plan.impacts.find((entry) => entry.key === key);
      if (!impact) return variant;
      if (impact.conflict !== null && !confirmed.has(key)) {
        skipped.push(key);
        return variant;
      }
      changed.push(key);
      return { ...variant, template: replaceSlotName(variant.template, plan.oldId, plan.newId) };
    });
  }

  return {
    message: {
      ...message,
      placeholders: message.placeholders.map((placeholder) =>
        placeholder.id === plan.oldId ? { ...placeholder, id: plan.newId } : placeholder,
      ),
      variants,
    },
    changed,
    skipped,
  };
}
