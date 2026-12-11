import { describe, expect, it } from 'vitest';
import {
  parseHash,
  serializeHash,
  validateState,
  DEFAULT_STATE,
  type ConsoleState,
} from '../src/core/state';
import { RecordIndex } from '../src/core/identity';
import type { CalibrationRecord } from '../src/core/types';

const records: CalibrationRecord[] = ['CAL-000013', 'CAL-000018', 'CAL-000123'].map((id, i) => ({
  id,
  legacyCode: '',
  name: '同名记录',
  item: 'x',
  unit: 'y',
  instrumentId: `INS-${i}`,
  instrumentSerial: 'SN',
  instrumentModel: 'M',
  batchId: 'BATCH-001',
  organization: 'org',
  operator: 'op',
  calibratedAt: '2025-01-01',
  validUntil: '2026-01-01',
  status: 'valid',
  result: 'pass',
  certificateNo: 'C',
}));
const index = new RecordIndex(records);
const batches = new Set(['BATCH-001']);

describe('hash 路由编解码', () => {
  it('空 hash 回退摘要路由', () => {
    expect(parseHash('').mode).toBe('summary');
    expect(parseHash('#/').mode).toBe('summary');
    expect(parseHash('#/')).toEqual(expect.objectContaining({ pathId: null, expanded: [] }));
  });

  it('稳定标识直达链接解析', () => {
    const r = parseHash('#/r/CAL-000013?q=SPRT&st=valid&b=BATCH-001');
    expect(r.mode).toBe('summary');
    expect(r.pathId).toBe('CAL-000013');
    expect(r.query).toBe('SPRT');
    expect(r.status).toBe('valid');
    expect(r.batch).toBe('BATCH-001');
  });

  it('图形链接携带展开集合/相机/类型过滤并可往返', () => {
    const state: ConsoleState = {
      ...DEFAULT_STATE,
      selectedId: 'CAL-000013',
      query: '温度',
      status: 'due-soon',
      batch: 'BATCH-001',
      graphOpen: true,
      graph: {
        focusId: 'CAL-000013',
        expanded: ['CAL-000018', 'CAL-000123'],
        camera: { x: 120.5, y: -80, k: 1.25 },
        hiddenTypes: ['shares-standard'],
      },
    };
    const hash = serializeHash(state);
    expect(hash.startsWith('#/g/CAL-000013?')).toBe(true);
    const parsed = parseHash(hash);
    expect(parsed.mode).toBe('graph');
    expect(parsed.pathId).toBe('CAL-000013');
    expect(parsed.query).toBe('温度');
    expect(parsed.status).toBe('due-soon');
    expect(parsed.expanded).toEqual(['CAL-000018', 'CAL-000123']);
    expect(parsed.camera).toEqual({ x: 121, y: -80, k: 1.25 });
    expect(parsed.hiddenTypes).toEqual(['shares-standard']);
  });

  it('畸形 hash 不抛异常且相机越界被丢弃', () => {
    expect(() => parseHash('#/g/??')).not.toThrow();
    const r = parseHash('#/g/CAL-000013?cam=1,2,99');
    expect(r.camera).toBeNull();
    const r2 = parseHash('#/g/CAL-000013?ht=bogus,recalibrates');
    expect(r2.hiddenTypes).toEqual(['recalibrates']);
  });
});

describe('持久化状态校验', () => {
  it('有效状态原样恢复', () => {
    const result = validateState(
      {
        selectedId: 'CAL-000018',
        query: 'x',
        status: 'expired',
        batch: 'BATCH-001',
        theme: 'dark',
        graphOpen: true,
        graph: {
          focusId: 'CAL-000013',
          expanded: ['CAL-000123'],
          camera: { x: 1, y: 2, k: 1 },
          hiddenTypes: [],
        },
      },
      index,
      batches,
    );
    expect(result.recovered).toEqual([]);
    expect(result.state.selectedId).toBe('CAL-000018');
    expect(result.state.theme).toBe('dark');
    expect(result.state.graph?.focusId).toBe('CAL-000013');
    expect(result.state.graph?.expanded).toEqual(['CAL-000123']);
    expect(result.state.graphOpen).toBe(true);
  });

  it('无效 id / 批次 / 相机被丢弃并记录 recovered，绝不进入状态', () => {
    const result = validateState(
      {
        selectedId: 'GHOST-999',
        batch: 'BATCH-NOPE',
        status: 'not-a-status' as never,
        graphOpen: true,
        graph: {
          focusId: 'GHOST-ROOT',
          expanded: ['CAL-000013', 'GHOST-CHILD'],
          camera: { x: 0, y: 0, k: 99 },
          hiddenTypes: ['traceable-to'],
        },
      },
      index,
      batches,
    );
    expect(result.state.selectedId).toBeNull();
    expect(result.state.batch).toBe('all');
    expect(result.state.status).toBe('all');
    // graph 焦点无效 -> 整个 graph 不恢复，graphOpen 也不成立
    expect(result.state.graph).toBeNull();
    expect(result.state.graphOpen).toBe(false);
    expect(result.recovered).toContain('selected:GHOST-999');
    expect(result.recovered).toContain('batch:BATCH-NOPE');
    expect(result.recovered).toContain('graph-focus:GHOST-ROOT');
  });

  it('graph 有效但 expanded 含失效 id 时只剔除坏项', () => {
    const result = validateState(
      {
        graph: {
          focusId: 'CAL-000013',
          expanded: ['CAL-000018', 'GHOST'],
          camera: null,
          hiddenTypes: [],
        },
      },
      index,
      batches,
    );
    expect(result.state.graph?.expanded).toEqual(['CAL-000018']);
    expect(result.recovered).toContain('expanded:GHOST');
  });

  it('null / 空持久化返回默认状态', () => {
    expect(validateState(null, index, batches).state.selectedId).toBeNull();
    expect(validateState({}, index, batches).state.theme).toBe('light');
  });
});
