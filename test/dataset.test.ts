import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

// 校验仓库中那份“固定数据”本身满足任务的硬约束与身份陷阱设计。
const dataDir = resolve(__dirname, '../public/data');
const recordsPayload = JSON.parse(readFileSync(resolve(dataDir, 'records.json'), 'utf8'));
const relationsPayload = JSON.parse(readFileSync(resolve(dataDir, 'relations.json'), 'utf8'));

const records = recordsPayload.records as Array<{
  id: string; name: string; instrumentId: string; batchId: string; status: string;
}>;
const edges = relationsPayload.edges as Array<{
  id: string; source: string; target: string; type: string;
}>;
const traps = recordsPayload.traps;

describe('固定数据集（真实生成产物）', () => {
  it('节点数至少一万，记录 id 全局唯一', () => {
    expect(records.length).toBeGreaterThanOrEqual(10000);
    expect(recordsPayload.count).toBe(records.length);
    const ids = new Set(records.map((r) => r.id));
    expect(ids.size).toBe(records.length);
  });

  it('边数量充足、id 唯一、端点全部存在、类型合法', () => {
    expect(edges.length).toBeGreaterThan(20000);
    const edgeIds = new Set(edges.map((e) => e.id));
    expect(edgeIds.size).toBe(edges.length);
    const idSet = new Set(records.map((r) => r.id));
    const validTypes = new Set(['traceable-to', 'recalibrates', 'revision-of', 'shares-standard']);
    for (const e of edges) {
      expect(idSet.has(e.source), `edge ${e.id} source ${e.source}`).toBe(true);
      expect(idSet.has(e.target), `edge ${e.id} target ${e.target}`).toBe(true);
      expect(validTypes.has(e.type)).toBe(true);
      expect(e.source).not.toBe(e.target);
    }
  });

  it('同名陷阱组的全部 id 存在且展示名完全相同（但 id 不同）', () => {
    for (const id of traps.sameNameIds) expect(records.find((r) => r.id === id)).toBeTruthy();
    const names = new Set(traps.sameNameIds.map((id: string) => records.find((r) => r.id === id)?.name));
    expect(names.size).toBe(1);
    expect(traps.sameNamePickA).not.toBe(traps.sameNamePickB);
    expect(traps.sameNameIds).toContain(traps.sameNamePickA);
    expect(traps.sameNameIds).toContain(traps.sameNamePickB);
  });

  it('近似标识对是不同的稳定记录', () => {
    for (const [a, b] of traps.nearIdPairs as [string, string][]) {
      expect(a).not.toBe(b);
      expect(records.find((r) => r.id === a)).toBeTruthy();
      expect(records.find((r) => r.id === b)).toBeTruthy();
    }
  });

  it('主焦点与批次枢纽都有大量关系（可展开/折叠演示）', () => {
    const degree = new Map<string, number>();
    for (const e of edges) {
      degree.set(e.source, (degree.get(e.source) ?? 0) + 1);
      degree.set(e.target, (degree.get(e.target) ?? 0) + 1);
    }
    expect(degree.get(traps.focus)).toBeGreaterThanOrEqual(4);
    expect(degree.get(traps.batchHubOfFocus)).toBeGreaterThanOrEqual(40);
  });

  it('每种关系类型都有可观数量', () => {
    const counts = new Map<string, number>();
    for (const e of edges) counts.set(e.type, (counts.get(e.type) ?? 0) + 1);
    for (const t of ['traceable-to', 'recalibrates', 'revision-of', 'shares-standard']) {
      expect(counts.get(t) ?? 0).toBeGreaterThan(200);
    }
  });
});
