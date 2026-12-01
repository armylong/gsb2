import type { LanguageCode, MessageDef, PluralCategory, Variant } from '../types';

export const PLURAL_CATEGORIES: Record<LanguageCode, PluralCategory[]> = {
  'zh-CN': ['other'],
  'en-US': ['one', 'other'],
  'ru-RU': ['one', 'few', 'many', 'other'],
};

export const CATEGORY_LABELS: Record<PluralCategory, string> = {
  zero: 'zero · 零',
  one: 'one · 单数',
  two: 'two · 双数',
  few: 'few · 少数',
  many: 'many · 多数',
  other: 'other · 其他',
};

export function pluralCategory(language: LanguageCode, count: number): PluralCategory {
  if (language === 'en-US') return count === 1 ? 'one' : 'other';
  if (language === 'ru-RU') {
    const n = Math.abs(count);
    if (!Number.isInteger(n)) return 'other';
    const mod10 = n % 10;
    const mod100 = n % 100;
    if (mod10 === 1 && mod100 !== 11) return 'one';
    if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return 'few';
    return 'many';
  }
  return 'other';
}

/** Categories an integer count can actually select in this language. */
export function reachableCategories(language: LanguageCode): PluralCategory[] {
  const reachable = new Set<PluralCategory>();
  for (let count = 0; count <= 999; count += 1) {
    reachable.add(pluralCategory(language, count));
  }
  return PLURAL_CATEGORIES[language].filter((category) => reachable.has(category));
}

export function expectedCategories(message: MessageDef, language: LanguageCode): PluralCategory[] {
  if (!message.plural) return ['other'];
  return reachableCategories(language);
}

export function findVariant(variants: Variant[], category: PluralCategory): Variant | undefined {
  return variants.find((variant) => variant.category === category);
}

export function isUsableVariant(variant: Variant | undefined): variant is Variant {
  return Boolean(variant && variant.template.trim().length > 0);
}

export interface ResolvedVariant {
  requestedCategory: PluralCategory;
  category: PluralCategory | null;
  template: string;
  source: 'exact' | 'category-fallback' | 'language-fallback' | 'missing';
  sourceLanguage: LanguageCode | null;
  fallbackNote: string | null;
}

function usable(variants: Variant[], category: PluralCategory): Variant | undefined {
  const variant = findVariant(variants, category);
  return isUsableVariant(variant) ? variant : undefined;
}

export function resolveVariant(
  message: MessageDef,
  language: LanguageCode,
  count: number,
  baseLanguage: LanguageCode = 'zh-CN',
): ResolvedVariant {
  const requestedCategory = message.plural ? pluralCategory(language, count) : 'other';
  const own = message.variants[language] ?? [];
  const exact = usable(own, requestedCategory);
  if (exact) {
    return {
      requestedCategory,
      category: exact.category,
      template: exact.template,
      source: 'exact',
      sourceLanguage: language,
      fallbackNote: null,
    };
  }

  const ownOther = usable(own, 'other');
  if (ownOther) {
    const existsButEmpty = findVariant(own, requestedCategory);
    const reason = existsButEmpty
      ? `当前数量 ${count} 在 ${language} 命中 ${CATEGORY_LABELS[requestedCategory]}，但这个版本是空文本`
      : `当前数量 ${count} 在 ${language} 命中 ${CATEGORY_LABELS[requestedCategory]}，但本地稿没有这个版本`;
    return {
      requestedCategory,
      category: ownOther.category,
      template: ownOther.template,
      source: 'category-fallback',
      sourceLanguage: language,
      fallbackNote: `${reason}；先回退到同语言的 other 版本。`,
    };
  }

  const base = message.variants[baseLanguage] ?? [];
  const baseExact = usable(base, requestedCategory);
  if (baseExact) {
    return {
      requestedCategory,
      category: baseExact.category,
      template: baseExact.template,
      source: 'language-fallback',
      sourceLanguage: baseLanguage,
      fallbackNote: `${language} 没有可用的 ${CATEGORY_LABELS[requestedCategory]} 或 other 版本；回退到简体中文的 ${CATEGORY_LABELS[baseExact.category]}。`,
    };
  }
  const baseOther = usable(base, 'other');
  if (baseOther) {
    return {
      requestedCategory,
      category: baseOther.category,
      template: baseOther.template,
      source: 'language-fallback',
      sourceLanguage: baseLanguage,
      fallbackNote: `${language} 没有可用版本；回退到简体中文的 other 版本。`,
    };
  }

  return {
    requestedCategory,
    category: null,
    template: '',
    source: 'missing',
    sourceLanguage: null,
    fallbackNote: `${language} 与简体中文都没有可用译文。`,
  };
}

