// 数据加载：摘要数据随冷开加载；关系数据由 graph 模块在展开时自行请求，
// 主入口永远不会 fetch relations.json，也不会 import 任何 graph 资源。

import type { RecordsPayload, CalibrationRecord, DatasetTraps } from './types';
import { RecordIndex } from './identity';

export interface SummaryDataset {
  records: CalibrationRecord[];
  index: RecordIndex;
  traps: DatasetTraps;
  payloadBytes: number;
}

function dataUrl(file: string): string {
  // BASE_URL 由 Vite 注入（默认 '/'）；用 document.baseURI 兜底，保证静态托管子路径可用
  const base = (import.meta.env?.BASE_URL as string | undefined) ?? '/';
  return `${base.replace(/\/$/, '')}/data/${file}`;
}

export async function loadSummaryDataset(): Promise<SummaryDataset> {
  const url = dataUrl('records.json');
  const res = await fetch(url, { headers: { Accept: 'application/json' } });
  if (!res.ok) throw new Error(`摘要数据加载失败：HTTP ${res.status}（${url}）`);
  const text = await res.text();
  const payload = JSON.parse(text) as RecordsPayload;
  if (!Array.isArray(payload.records) || payload.records.length < 10000) {
    throw new Error(`固定数据节点数不足 10000：实际 ${payload.records?.length ?? 0}`);
  }
  return {
    records: payload.records,
    index: new RecordIndex(payload.records),
    traps: payload.traps,
    payloadBytes: new TextEncoder().encode(text).length,
  };
}

/** 仅被 graph 动态模块调用：拉取关系边（冷开摘要时此函数不会被引用到） */
export async function loadRelations(): Promise<{ edges: import('./types').RelationEdge[]; bytes: number }> {
  const url = dataUrl('relations.json');
  const res = await fetch(url, { headers: { Accept: 'application/json' } });
  if (!res.ok) throw new Error(`关系数据加载失败：HTTP ${res.status}（${url}）`);
  const text = await res.text();
  const payload = JSON.parse(text) as import('./types').RelationsPayload;
  return { edges: payload.edges, bytes: new TextEncoder().encode(text).length };
}

export { dataUrl };
