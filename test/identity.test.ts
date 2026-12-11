import { describe, expect, it } from 'vitest';
import {
  RecordIndex,
  isSameRecord,
  normalizeQuery,
  queryTokens,
  idRelation,
  levenshtein,
} from '../src/core/identity';
import type { CalibrationRecord } from '../src/core/types';

function makeRecord(partial: Partial<CalibrationRecord> & { id: string }): CalibrationRecord {
  return {
    legacyCode: '',
    name: '标准压力表 Y-100 校准记录',
    item: '压力示值',
    unit: 'MPa',
    instrumentId: 'INS-Y100-0001',
    instrumentSerial: 'SN-Y100-01001',
    instrumentModel: '精密压力表 Y-100',
    batchId: 'BATCH-2024-001',
    organization: '华北区计量校准中心',
    operator: '王建国',
    calibratedAt: '2024-03-01',
    validUntil: '2025-03-01',
    status: 'valid',
    result: 'pass',
    certificateNo: 'CERT-2024-0000001',
    ...partial,
  };
}

describe('稳定标识身份', () => {
  const records = [
    makeRecord({ id: 'CAL-000013', name: '标准铂电阻温度计 SPRT-25 校准记录', instrumentId: 'INS-SPRT25-0002' }),
    makeRecord({ id: 'CAL-000018', name: '标准铂电阻温度计 SPRT-25 校准记录', instrumentId: 'INS-SPRT25-0002', calibratedAt: '2025-06-01' }),
    makeRecord({ id: 'CAL-000123', legacyCode: 'JL-CAL-000123', instrumentId: 'INS-Y100-0013' }),
    makeRecord({ id: 'CAL-001230', legacyCode: 'JL-CAL-001230', instrumentId: 'INS-Y100-0123' }),
  ];
  const index = new RecordIndex(records);

  it('只按 canonical id 判定同一记录，同名绝不等于同一条', () => {
    expect(isSameRecord('CAL-000013', 'CAL-000013')).toBe(true);
    expect(isSameRecord('CAL-000013', 'CAL-000018')).toBe(false);
    expect(isSameRecord('CAL-000013', null)).toBe(false);
    expect(isSameRecord(undefined, 'CAL-000013')).toBe(false);
    // 展示名相同也不能判同
    expect(index.get('CAL-000013')?.name).toBe(index.get('CAL-000018')?.name);
    expect(index.get('CAL-000013')?.id).not.toBe(index.get('CAL-000018')?.id);
  });

  it('同名组与同仪器组都返回全部稳定 id，且不自动择一', () => {
    const sameName = index.sameNameIds('CAL-000013');
    expect(sameName).toContain('CAL-000013');
    expect(sameName).toContain('CAL-000018');
    expect(sameName.length).toBe(2);
    const sameInstrument = index.sameInstrumentIds('CAL-000013');
    expect(sameInstrument).toEqual(['CAL-000013', 'CAL-000018']);
  });

  it('近似标识被识别为 near/prefix 但身份仍然严格区分', () => {
    expect(idRelation('CAL-000123', 'CAL-001230')).toBe('near');
    expect(idRelation('CAL-000427', 'CAL-004270')).toBe('near');
    expect(idRelation('CAL-000123', 'CAL-0001230')).toBe('prefix');
    expect(levenshtein('CAL-000123', 'CAL-001230')).toBeGreaterThan(0);
    expect(index.has('CAL-000123')).toBe(true);
    expect(index.has('CAL-001230')).toBe(true);
    expect(index.has('CAL-0001230')).toBe(false);
  });

  it('查询规范化与 AND 分词', () => {
    expect(normalizeQuery('  标准  铂电阻 ')).toBe('标准 铂电阻');
    expect(queryTokens('  CAL-000013  SPRT ')).toEqual(['cal-000013', 'sprt']);
    expect(queryTokens('')).toEqual([]);
  });

  it('重复 id 被检出且不覆盖已有记录', () => {
    const dup = new RecordIndex([
      makeRecord({ id: 'DUP-1', operator: '甲' }),
      makeRecord({ id: 'DUP-1', operator: '乙' }),
    ]);
    expect(dup.duplicateIds).toEqual(['DUP-1']);
    expect(dup.get('DUP-1')?.operator).toBe('甲');
  });
});
