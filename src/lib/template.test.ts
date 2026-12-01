import { describe, expect, it } from 'vitest';
import { createInitialMessages } from '../data/messages';
import { pluralCategory, resolveVariant } from './plural';
import {
  auditMessage,
  collectUndeclaredSlots,
  renderMessage,
  renderTemplate,
  slotUsage,
  tokenize,
  validateVariant,
} from './template';

const messages = createInitialMessages();
const booking = messages.find((message) => message.id === 'booking-confirmed')!;
const reminder = messages.find((message) => message.id === 'event-reminder')!;
const venue = messages.find((message) => message.id === 'venue-change')!;

describe('tokenize', () => {
  it('keeps literal parentheses and unknown brace groups as text', () => {
    const tokens = tokenize('请到（{address}）取票，普通 (括号) 保留，{a, b} 也不是替换位。');
    expect(tokens.filter((token) => token.type === 'slot')).toHaveLength(1);
    const text = tokens.map((token) => (token.type === 'text' ? token.value : token.raw)).join('');
    expect(text).toBe('请到（{address}）取票，普通 (括号) 保留，{a, b} 也不是替换位。');
  });

  it('supports escaped braces and repeated out-of-order slots', () => {
    const tokens = tokenize('{{literal}} {b} {a} {b}');
    expect(tokens.map((token) => (token.type === 'text' ? `text:${token.value}` : `slot:${token.name}`))).toEqual([
      'text:{literal} ',
      'slot:b',
      'text: ',
      'slot:a',
      'text: ',
      'slot:b',
    ]);
  });
});

describe('plural rules', () => {
  it('matches Russian CLDR boundaries', () => {
    expect(pluralCategory('ru-RU', 0)).toBe('many');
    expect(pluralCategory('ru-RU', 1)).toBe('one');
    expect(pluralCategory('ru-RU', 3)).toBe('few');
    expect(pluralCategory('ru-RU', 11)).toBe('many');
    expect(pluralCategory('ru-RU', 21)).toBe('one');
    expect(pluralCategory('en-US', 1)).toBe('one');
    expect(pluralCategory('en-US', 0)).toBe('other');
    expect(pluralCategory('zh-CN', 999)).toBe('other');
  });
});

describe('renderMessage', () => {
  it('renders repeated slots and ordinary parentheses without escaping', () => {
    const rendered = renderMessage(booking, 'zh-CN', { name: '张伟', count: 2, address: '东门' });
    const text = rendered.runs.map((run) => run.text).join('');
    expect(text).toBe('张伟，你好！已为你预订 2 张票，请到（东门）取票。祝好，张伟。');
    expect(rendered.notes).toHaveLength(0);
  });

  it('uses the default text for an empty optional address and explains why', () => {
    const rendered = renderMessage(booking, 'en-US', { name: 'Chen', count: 1, address: '' });
    const text = rendered.runs.map((run) => run.text).join('');
    expect(text).toContain('the ticket desk');
    const defaultRun = rendered.runs.find((run) => run.kind === 'default');
    expect(defaultRun).toBeDefined();
    const note = rendered.notes.find((entry) => entry.title.includes('补充地址为空'));
    expect(note?.detail).toContain('the ticket desk');
  });

  it('falls back from a missing category to other and records the reason', () => {
    const rendered = renderMessage(reminder, 'ru-RU', { name: 'Иван', count: 3, address: '东门' });
    expect(rendered.resolved.source).toBe('category-fallback');
    expect(rendered.resolved.requestedCategory).toBe('few');
    expect(rendered.notes.some((note) => note.title.includes('正文版本发生回退'))).toBe(true);
  });

  it('marks an undeclared slot literally with a footnote', () => {
    const rendered = renderMessage(venue, 'ru-RU', { name: '赵六', count: 1, address: '西门' });
    expect(rendered.runs.some((run) => run.kind === 'unknown' && run.text === '{venue}')).toBe(true);
    const note = rendered.notes.find((entry) => entry.tone === 'unknown');
    expect(note?.detail).toContain('消息约定');
  });

  it('validates every language variant of a message, not only the one on screen', () => {
    const report = auditMessage(reminder);
    const russian = report.languages.find((language) => language.language === 'ru-RU')!;
    const many = russian.rows.find((row) => row.category === 'many')!;
    expect(many.variant).toBeNull();
    expect(many.issues.some((issue) => issue.code === 'MISSING_VARIANT')).toBe(true);
    const other = russian.rows.find((row) => row.category === 'other')!;
    expect(other.issues.some((issue) => issue.code === 'MISSING_OPTIONAL_SLOT')).toBe(true);
    // the page may be showing zh-CN, but the audit still reports the Russian problems
    expect(report.errors + report.warnings).toBeGreaterThan(0);
  });

  it('flags a required slot missing from the simplified Chinese local copy', () => {
    const refund = messages.find((message) => message.id === 'refund-progress')!;
    const check = validateVariant(refund, refund.variants['zh-CN'][0]);
    expect(check.issues.some((issue) => issue.code === 'MISSING_REQUIRED_SLOT')).toBe(true);
    expect(check.issues.find((issue) => issue.code === 'MISSING_REQUIRED_SLOT')?.slotId).toBe('name');
  });
});

describe('resolveVariant', () => {
  it('returns an English exact match for count 1', () => {
    const resolved = resolveVariant(booking, 'en-US', 1);
    expect(resolved.source).toBe('exact');
    expect(resolved.requestedCategory).toBe('one');
    const rendered = renderMessage(booking, 'en-US', { name: 'Chen', count: 1, address: 'Gate' });
    expect(rendered.runs.map((run) => run.text).join('')).toContain('1 ticket is booked');
  });

  it('reports a missing template when neither the language nor zh-CN can help', () => {
    const stripped = {
      ...booking,
      variants: { 'zh-CN': [], 'en-US': [], 'ru-RU': [] },
    };
    const resolved = resolveVariant(stripped, 'ru-RU', 3);
    expect(resolved.source).toBe('missing');
    expect(resolved.template).toBe('');
    expect(resolved.fallbackNote).toContain('没有可用译文');
  });
});

describe('helpers', () => {
  it('counts repeated slot usage', () => {
    expect(slotUsage('{name} {count} {name}').get('name')).toBe(2);
  });

  it('collects undeclared slots with the variants they appear in', () => {
    const undeclared = collectUndeclaredSlots(venue);
    expect(undeclared.map((slot) => slot.id)).toEqual(['venue']);
    expect(undeclared[0].languages).toEqual(['en-US', 'ru-RU']);
    expect(undeclared[0].categories).toEqual(['en-US:other', 'ru-RU:other']);
  });

  it('renders literal text when the template is empty', () => {
    const rendered = renderTemplate(booking, 'zh-CN', '', { name: 'a', count: 1, address: '' });
    expect(rendered.runs).toHaveLength(0);
  });
});
