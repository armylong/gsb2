import type { ChainDef, Drawing } from './model';

// 内置练习图：反向标注 / 米制英制混合+共用尺寸 / 断链（缺标注）

export const DRAWINGS: Drawing[] = [
  {
    id: 'd1',
    name: '轴肩组件（反向标注）',
    note: '总长 L→R 与轴肩位置 R→S 都从端面标注，求 L→S 必须反向使用 D2。链 L→S 的要求上限 65.15 与链最大值恰好相等，用来验证“卡界限判合格”。',
    features: [
      { id: 'L', label: 'L 左端面' },
      { id: 'S', label: 'S 轴肩面' },
      { id: 'R', label: 'R 右端面' },
    ],
    dims: [
      { id: 'D1', label: 'D1 总长', from: 'L', to: 'R', unit: 'mm', nominal: '100', tolPlus: '0.10', tolMinus: '0.10' },
      { id: 'D2', label: 'D2 轴肩(到右端)', from: 'S', to: 'R', unit: 'mm', nominal: '35', tolPlus: '0.05', tolMinus: '0.05' },
    ],
  },
  {
    id: 'd2',
    name: '过渡板（米制/英制混合，共用尺寸）',
    note: 'E1、E3 为英制，E2 为米制，内部按 1 in = 25.4 mm 精确换算。链 P→R 与 P→S 共用 E1、E2，用“链间对比”求两链之差时共用部分会抵消，不会重复累积误差。',
    features: [
      { id: 'P', label: 'P 左基准面' },
      { id: 'Q', label: 'Q 孔1中心' },
      { id: 'R', label: 'R 孔2中心' },
      { id: 'S', label: 'S 右端面' },
    ],
    dims: [
      { id: 'E1', label: 'E1', from: 'P', to: 'Q', unit: 'in', nominal: '2.000', tolPlus: '0.005', tolMinus: '0.005' },
      { id: 'E2', label: 'E2', from: 'Q', to: 'R', unit: 'mm', nominal: '25', tolPlus: '0.10', tolMinus: '0.10' },
      { id: 'E3', label: 'E3', from: 'R', to: 'S', unit: 'in', nominal: '0.500', tolPlus: '0.003', tolMinus: '0.001' },
    ],
  },
  {
    id: 'd3',
    name: '盖板（断链示例）',
    note: 'F2 只标了名义值和上偏差，下偏差缺失：经过它的链 U→W 保留但不出数，并指明缺哪一项；不经过它的链 W→X 照常出数。可在试算方案里补上 F2 下偏差观察链路恢复。',
    features: [
      { id: 'U', label: 'U 左端面' },
      { id: 'V', label: 'V 槽左边' },
      { id: 'W', label: 'W 槽右边' },
      { id: 'X', label: 'X 右端面' },
    ],
    dims: [
      { id: 'F1', label: 'F1', from: 'U', to: 'V', unit: 'mm', nominal: '40', tolPlus: '0.05', tolMinus: '0.05' },
      { id: 'F2', label: 'F2', from: 'V', to: 'W', unit: 'mm', nominal: '25', tolPlus: '0.05' },
      { id: 'F3', label: 'F3', from: 'W', to: 'X', unit: 'mm', nominal: '30', tolPlus: '0.10', tolMinus: '0.10' },
    ],
  },
];

export const DEFAULT_CHAINS: ChainDef[] = [
  { id: 'c-d1-1', drawingId: 'd1', from: 'L', to: 'S', specMin: '64.85', specMax: '65.15' },
  { id: 'c-d2-1', drawingId: 'd2', from: 'P', to: 'R', specMin: '75.573', specMax: '76.027' },
  { id: 'c-d2-2', drawingId: 'd2', from: 'P', to: 'S' },
  { id: 'c-d3-1', drawingId: 'd3', from: 'U', to: 'W' },
  { id: 'c-d3-2', drawingId: 'd3', from: 'W', to: 'X', specMax: '30.10' },
];
