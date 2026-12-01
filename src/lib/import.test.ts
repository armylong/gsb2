import { describe, expect, it } from 'vitest';
import { IMPORT_EXAMPLES, buildChecklist, parseAndValidate } from './import';

describe('parseAndValidate', () => {
  it('accepts a flat object and keeps all three fields', () => {
    const result = parseAndValidate('{"name":"张伟","count":2,"address":"东门"}');
    expect(result.fatal).toBeNull();
    expect(result.accepted).toEqual({ name: '张伟', count: 2, address: '东门' });
    expect(result.pending).toHaveLength(0);
  });

  it('accepts the wrapped samples object and a label', () => {
    const result = parseAndValidate('{"label":"测试","samples":{"name":"A","count":1,"address":""}}');
    expect(result.label).toBe('测试');
    expect(result.accepted).toEqual({ name: 'A', count: 1, address: '' });
    expect(result.checks.find((check) => check.field === 'address')?.warning).toContain('缺省');
  });

  it('keeps a bad field pending while the other fields still apply', () => {
    const result = parseAndValidate('{"name":"周洋","count":"21","address":"东门"}');
    expect(result.accepted).toEqual({ name: '周洋', address: '东门' });
    expect(result.pending).toHaveLength(1);
    expect(result.pending[0].field).toBe('count');
    expect(result.pending[0].raw).toBe('21');
  });

  it('accepts a missing address as empty with a warning', () => {
    const result = parseAndValidate('{"name":"陈晨","count":4}');
    expect(result.accepted.address).toBe('');
    expect(result.checks.find((check) => check.field === 'address')?.ok).toBe(true);
  });

  it('reports unknown keys without rejecting the payload', () => {
    const result = parseAndValidate('{"name":"A","count":1,"address":"x","ticketType":"student"}');
    expect(result.ignoredKeys).toEqual(['ticketType']);
    expect(result.pending).toHaveLength(0);
  });

  it('rejects broken JSON and non-object roots', () => {
    expect(parseAndValidate('{').fatal).toContain('JSON 解析失败');
    expect(parseAndValidate('[]').fatal).toContain('最外层');
  });

  it('leaves out-of-range and negative counts pending', () => {
    expect(parseAndValidate('{"name":"A","count":-1}').pending[0].field).toBe('count');
    expect(parseAndValidate('{"name":"A","count":1000000}').pending[0].field).toBe('count');
    expect(parseAndValidate('{"name":"A","count":1.5}').pending[0].field).toBe('count');
  });

  it('ships examples covering long names, boundaries and a missing address', () => {
    const results = IMPORT_EXAMPLES.map((example) => parseAndValidate(example.payload));
    expect(results[0].accepted.name?.length ?? 0).toBeGreaterThan(20);
    expect(results[0].checks.find((check) => check.field === 'name')?.warning).toContain('长姓名');
    expect(results[1].pending.map((entry) => entry.field)).toEqual(['count']);
    expect(results[1].accepted.name).toBe('周洋');
    expect(results[2].accepted.address).toBe('');
  });
});

describe('buildChecklist', () => {
  it('includes long-name, boundary and missing-address steps that carry their own values', () => {
    const steps = buildChecklist();
    expect(steps.some((step) => step.group === '长姓名')).toBe(true);
    expect(steps.filter((step) => step.group === '数量边界').map((step) => step.values.count)).toEqual([0, 1, 3, 21]);
    expect(steps.some((step) => step.group === '漏了地址' && step.values.address === '' )).toBe(true);
    for (const step of steps) {
      expect(step.values.name.length + String(step.values.count).length > 0).toBe(true);
    }
  });
});
