// 关系类型元数据：颜色取自 dataviz 校验过的固定分类色槽（前 4 槽，固定顺序不循环），
// 并用线型 + 中文图例 + 画布文字标签做二次编码，颜色永不单独承载含义。

import type { RelationTypeId, RelationTypeMeta } from './types';

export const RELATION_TYPES: Record<RelationTypeId, RelationTypeMeta> = {
  'traceable-to': {
    id: 'traceable-to',
    label: '量值溯源',
    directed: true,
    dash: [],
    colorLight: '#2a78d6', // series-1 blue
    colorDark: '#3987e5',
    description: '本记录的量值溯源到更高等级标准记录',
  },
  recalibrates: {
    id: 'recalibrates',
    label: '周期复校',
    directed: true,
    dash: [7, 4],
    colorLight: '#eb6834', // series-2 orange
    colorDark: '#d95926',
    description: '同一台仪器的下一次周期校准替代上一次',
  },
  'revision-of': {
    id: 'revision-of',
    label: '修订替代',
    directed: true,
    dash: [2, 3],
    colorLight: '#1baf7a', // series-3 aqua
    colorDark: '#199e70',
    description: '修订换发的记录替代原证书记录',
  },
  'shares-standard': {
    id: 'shares-standard',
    label: '共用标准器',
    directed: false,
    dash: [1, 4],
    colorLight: '#eda100', // series-4 yellow
    colorDark: '#c98500',
    description: '同一校准批次内多条记录共用同一标准器',
  },
};

export const RELATION_TYPE_ORDER: RelationTypeId[] = [
  'traceable-to',
  'recalibrates',
  'revision-of',
  'shares-standard',
];

export function relationColor(type: RelationTypeId, dark: boolean): string {
  const meta = RELATION_TYPES[type];
  return dark ? meta.colorDark : meta.colorLight;
}

// 记录状态色（固定状态色板；画布中同时以描边 + 状态图例文字 + 详情文案表达）
export const STATUS_META: Record<
  string,
  { label: string; colorLight: string; colorDark: string; glyph: string }
> = {
  valid: { label: '有效', colorLight: '#0ca30c', colorDark: '#0ca30c', glyph: '✓' },
  'due-soon': { label: '临期', colorLight: '#c98500', colorDark: '#fab219', glyph: '◷' },
  expired: { label: '已过期', colorLight: '#d03b3b', colorDark: '#e66767', glyph: '!' },
  revised: { label: '已修订', colorLight: '#6250d6', colorDark: '#9085e9', glyph: '↻' },
};
