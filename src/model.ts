import type { Unit } from './exact';

export interface FeatureDef {
  id: string;
  label: string;
}

/** 图上一个标注尺寸：from→to 为标注方向，链中可以正向或反向使用 */
export interface DimDef {
  id: string;
  label: string;
  from: string;
  to: string;
  unit: Unit;
  nominal?: string; // 十进制字符串，单位同 unit；缺省表示图上未标
  tolPlus?: string; // 上偏差（≥0）
  tolMinus?: string; // 下偏差（≥0）
}

export interface Drawing {
  id: string;
  name: string;
  note: string;
  features: FeatureDef[];
  dims: DimDef[];
}

/** 试算方案对某个尺寸的覆盖；字段缺省表示沿用图注 */
export interface DimOverride {
  nominal?: string;
  tolPlus?: string;
  tolMinus?: string;
}

export interface Scenario {
  id: string;
  name: string;
  parentId: string | null; // 复制来源，用于前后对比
  overrides: Record<string, DimOverride>;
}

/** 一条尺寸链：求 from 到 to 的距离；specMin/specMax 为 mm 字符串 */
export interface ChainDef {
  id: string;
  drawingId: string;
  from: string;
  to: string;
  specMin?: string;
  specMax?: string;
}
