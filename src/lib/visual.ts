import type { Batch, BatchFilter, CellPlacement, RawReading } from '../types';

/** 小格在当前试算条件下的视觉类别(决定填色) */
export type CellVisual =
  | 'ok'
  | 'zero'
  | 'unmeasured'
  | 'unusable'
  | 'remeasure'
  | 'excluded-manual'
  | 'excluded-box';

export interface CellVisualInfo {
  visual: CellVisual;
  reading: RawReading | undefined;
  effectiveValue: number | null;
  isManualExcluded: boolean;
  isBoxExcluded: boolean;
  remeasured: boolean;
}

export function visualOf(cell: CellPlacement, batch: Batch, filter: BatchFilter): CellVisualInfo {
  const reading = batch.readings.find((r) => r.cellId === cell.cellId);
  const remeasure = filter.remeasures.find((r) => r.cellId === cell.cellId);
  const isManualExcluded = filter.excludedCellIds.includes(cell.cellId);
  let isBoxExcluded = false;
  // 与 engine 保持同一套中心判定,这里只做着色
  if (filter.box && filter.boxMode !== 'none') {
    const cx = cell.x + cell.w / 2;
    const cy = cell.y + cell.h / 2;
    const inside = cx >= filter.box.x && cx <= filter.box.x + filter.box.w && cy >= filter.box.y && cy <= filter.box.y + filter.box.h;
    isBoxExcluded = filter.boxMode === 'include' ? !inside : inside;
  }

  if (isBoxExcluded) {
    return { visual: 'excluded-box', reading, effectiveValue: remeasure?.value ?? reading?.value ?? null, isManualExcluded, isBoxExcluded, remeasured: !!remeasure };
  }
  if (isManualExcluded) {
    return { visual: 'excluded-manual', reading, effectiveValue: remeasure?.value ?? reading?.value ?? null, isManualExcluded, isBoxExcluded, remeasured: !!remeasure };
  }
  if (remeasure) {
    return { visual: 'remeasure', reading, effectiveValue: remeasure.value, isManualExcluded, isBoxExcluded, remeasured: true };
  }
  if (!reading || reading.status === 'unmeasured') {
    return { visual: 'unmeasured', reading, effectiveValue: null, isManualExcluded, isBoxExcluded, remeasured: false };
  }
  if (reading.status === 'unusable') {
    return { visual: 'unusable', reading, effectiveValue: null, isManualExcluded, isBoxExcluded, remeasured: false };
  }
  return {
    visual: reading.value === 0 ? 'zero' : 'ok',
    reading,
    effectiveValue: reading.value,
    isManualExcluded,
    isBoxExcluded,
    remeasured: false,
  };
}

export const FILL: Record<CellVisual, string> = {
  ok: '#dcefe3',
  zero: '#f4ecd2',
  unmeasured: '#ecefeb',
  unusable: '#f8e4d8',
  remeasure: '#e7e1f5',
  'excluded-manual': '#f3e3e3',
  'excluded-box': '#e4e8e3',
};

export const STROKE: Record<CellVisual, string> = {
  ok: '#7fb596',
  zero: '#c8ac57',
  unmeasured: '#b9c1ba',
  unusable: '#d99a7c',
  remeasure: '#9c86cf',
  'excluded-manual': '#d18b8b',
  'excluded-box': '#aab4ab',
};

export const VISUAL_LABEL: Record<CellVisual, string> = {
  ok: '有效读数',
  zero: '明确为 0',
  unmeasured: '当天未测',
  unusable: '测了不能用',
  remeasure: '补测读数',
  'excluded-manual': '手动勾掉',
  'excluded-box': '框选剔除',
};
