import { describe, expect, it } from 'vitest';
import { createInitialMessages } from '../data/messages';
import { analyzeRename, applyRename, replaceSlotName } from './rename';

const messages = createInitialMessages();
const booking = messages.find((message) => message.id === 'booking-confirmed')!;
const venue = messages.find((message) => message.id === 'venue-change')!;

describe('analyzeRename', () => {
  it('lists every language and variant that contains the old slot', () => {
    const plan = analyzeRename(booking, 'name', 'guest');
    expect(plan.valid).toBe(true);
    expect(plan.impacts.map((impact) => impact.key)).toEqual([
      'zh-CN:other',
      'en-US:one',
      'en-US:other',
      'ru-RU:one',
      'ru-RU:few',
      'ru-RU:many',
      'ru-RU:other',
    ]);
    expect(plan.autoKeys).toHaveLength(7);
    expect(plan.conflictKeys).toHaveLength(0);
  });

  it('groups auto-renames and flags variants that already contain the target name', () => {
    const plan = analyzeRename(venue, 'venue', 'address');
    expect(plan.valid).toBe(true);
    expect(plan.impacts.map((impact) => impact.key)).toEqual(['en-US:other', 'ru-RU:other']);
    const english = plan.impacts.find((impact) => impact.key === 'en-US:other')!;
    const russian = plan.impacts.find((impact) => impact.key === 'ru-RU:other')!;
    expect(english.conflict).toBe('target-present');
    expect(english.newCount).toBe(1);
    expect(russian.conflict).toBeNull();
    expect(plan.autoKeys).toEqual(['ru-RU:other']);
    expect(plan.conflictKeys).toEqual(['en-US:other']);
  });

  it('reports languages with no occurrence at all', () => {
    const plan = analyzeRename({ ...venue, placeholders: [...venue.placeholders, extra('note')] }, 'note', 'note2');
    expect(plan.impacts).toEqual([]);
    expect(plan.unchangedLanguages).toEqual(['zh-CN', 'en-US', 'ru-RU']);
  });

  it('blocks invalid identifiers and collisions between two declared slots', () => {
    const invalid = analyzeRename(booking, 'name', '1bad');
    expect(invalid.valid).toBe(false);
    expect(invalid.blockers.some((blocker) => blocker.includes('英文字母'))).toBe(true);

    const collision = analyzeRename(booking, 'name', 'count');
    expect(collision.valid).toBe(false);
    expect(collision.blockers.some((blocker) => blocker.includes('独立字段'))).toBe(true);

    const same = analyzeRename(booking, 'name', 'name');
    expect(same.valid).toBe(false);
  });
});

describe('applyRename', () => {
  it('rewrites auto variants and leaves unconfirmed conflicts untouched', () => {
    const plan = analyzeRename(venue, 'venue', 'address');
    const result = applyRename(venue, plan, { confirmedKeys: [] });
    expect(result.changed).toEqual(['ru-RU:other']);
    expect(result.skipped).toEqual(['en-US:other']);
    expect(result.message.variants['ru-RU'][0].template).toContain('({address})');
    expect(result.message.variants['en-US'][0].template).toContain('{venue}');
    expect(result.message.placeholders.map((placeholder) => placeholder.id)).not.toContain('venue');
  });

  it('applies a human-confirmed conflict and keeps both occurrences', () => {
    const plan = analyzeRename(venue, 'venue', 'address');
    const result = applyRename(venue, plan, { confirmedKeys: ['en-US:other'] });
    expect(result.changed).toEqual(['en-US:other', 'ru-RU:other']);
    const english = result.message.variants['en-US'][0].template;
    expect(english.match(/\{address\}/g)).toHaveLength(2);
    expect(english).not.toContain('{venue}');
  });

  it('does not mutate the source message', () => {
    const plan = analyzeRename(booking, 'name', 'guest');
    applyRename(booking, plan, { confirmedKeys: [] });
    expect(booking.variants['zh-CN'][0].template).toContain('{name}');
  });
});

describe('replaceSlotName', () => {
  it('leaves literal braces, escapes and prose untouched', () => {
    const template = '{{keep}} ({addr}) {addr} {address}';
    expect(replaceSlotName(template, 'addr', 'venue')).toBe('{{keep}} ({venue}) {venue} {address}');
  });
});

function extra(id: string) {
  return {
    id,
    label: '备注',
    required: false,
    kind: 'text' as const,
    sampleField: 'address' as const,
    hint: '',
    fallback: { 'zh-CN': 'x', 'en-US': 'x', 'ru-RU': 'x' },
  };
}
