import type { BoardDef } from '../types';

/**
 * 接板 A：并联支路板
 * 高、低两个水源先汇入母管，经过总阀 V1、单向阀 C1 后分成上下两条并联支路，
 * 每个支路挂一个出口，末端再汇入出口 C。重点演示：关一条支路，另一路仍供水。
 */
const boardA: BoardDef = {
  id: 'parallel',
  name: '接板 A · 双水源并联板',
  description:
    '两个水源经总阀与单向阀进入并联母管，上、下支路各带一个出口。试着只关 V3，看看出口 A 是否真的断水。',
  nodes: [
    { id: 'SH', kind: 'source', label: '高区水源', x: 70, y: 110, sourceColor: '#2563eb' },
    { id: 'SL', kind: 'source', label: '低区水源', x: 70, y: 330, sourceColor: '#0891b2' },
    { id: 'T0', kind: 'junction', label: '混合三通', x: 250, y: 220 },
    { id: 'V1', kind: 'valve', label: 'V1 总阀', x: 380, y: 220 },
    { id: 'C1', kind: 'check', label: 'C1 单向阀', x: 490, y: 220, checkDir: ['V1', 'T1'] },
    { id: 'T1', kind: 'junction', label: '分流三通', x: 590, y: 220 },

    { id: 'V2', kind: 'valve', label: 'V2 上支路阀', x: 700, y: 110 },
    { id: 'V3', kind: 'valve', label: 'V3 下支路阀', x: 700, y: 330 },
    { id: 'T2', kind: 'junction', label: '汇合三通', x: 810, y: 220 },

    { id: 'OA', kind: 'outlet', label: '出口 A', x: 810, y: 110 },
    { id: 'OB', kind: 'outlet', label: '出口 B', x: 810, y: 330 },
    { id: 'OC', kind: 'outlet', label: '出口 C', x: 880, y: 220 },
  ],
  edges: [
    { id: 'e1', a: 'SH', b: 'T0', waypoints: [{ x: 250, y: 110 }] },
    { id: 'e2', a: 'SL', b: 'T0', waypoints: [{ x: 250, y: 330 }] },
    { id: 'e3', a: 'T0', b: 'V1' },
    { id: 'e4', a: 'V1', b: 'C1' },
    { id: 'e5', a: 'C1', b: 'T1' },

    { id: 'e6', a: 'T1', b: 'V2', waypoints: [{ x: 590, y: 110 }] },
    { id: 'e7', a: 'V2', b: 'OA', waypoints: [{ x: 810, y: 110 }] },
    { id: 'e8', a: 'T1', b: 'V3', waypoints: [{ x: 590, y: 330 }] },
    { id: 'e9', a: 'V3', b: 'OB', waypoints: [{ x: 810, y: 330 }] },

    { id: 'e10', a: 'V2', b: 'T2', waypoints: [{ x: 810, y: 110 }, { x: 810, y: 220 }] },
    { id: 'e11', a: 'V3', b: 'T2', waypoints: [{ x: 810, y: 330 }, { x: 810, y: 220 }] },
    { id: 'e12', a: 'T2', b: 'OC' },
  ],
  presets: [
    {
      id: 'a-normal',
      title: '正常工况：全部打开',
      valves: {},
      brief: '所有阀全开，观察每个出口各能接到哪个水源。',
    },
    {
      id: 'a-close-v3',
      title: '检修：关掉下支路 V3',
      valves: { V3: 'closed' },
      brief: 'V3 关了，出口 B 还有水吗？出口 C 呢？点出口 B 查看阻断原因。',
    },
    {
      id: 'a-overhaul',
      title: '检修：只留上支路',
      valves: { V1: 'open', V3: 'closed' },
      brief: '把 V3 锁住，再试 V1、V2 的组合，找一组让出口 C 不断水的方案。',
    },
  ],
};

/**
 * 接板 B：环路 + 反向单向阀 + 未接线出口
 * 上下两条横管在右端用立管连通形成环路，立管上装一只"装反了"的单向阀 C2；
 * 另留一个完全没接管的出口 F，专门区分"没接线"和"阀没开"。
 */
const boardB: BoardDef = {
  id: 'loop',
  name: '接板 B · 环路与反向单向阀板',
  description:
    '上下横管与右端立管构成环路，C2 被装反（只许自下向上）。还有一个出口 F 根本没接管。试试关掉 V4、V5，看环路如何救场。',
  nodes: [
    { id: 'SH', kind: 'source', label: '高区水源', x: 70, y: 100, sourceColor: '#2563eb' },
    { id: 'SL', kind: 'source', label: '低区水源', x: 70, y: 460, sourceColor: '#0891b2' },
    { id: 'C1', kind: 'check', label: 'C1 单向阀', x: 200, y: 100, checkDir: ['SH', 'V4'] },
    { id: 'C3', kind: 'check', label: 'C3 单向阀', x: 200, y: 460, checkDir: ['SL', 'V7'] },

    { id: 'V4', kind: 'valve', label: 'V4 上管阀', x: 330, y: 100 },
    { id: 'V5', kind: 'valve', label: 'V5 上管出口阀', x: 560, y: 100 },
    { id: 'V6', kind: 'valve', label: 'V6 下管出口阀', x: 560, y: 460 },
    { id: 'V7', kind: 'valve', label: 'V7 下管阀', x: 330, y: 460 },

    { id: 'C2', kind: 'check', label: 'C2 装反的单向阀', x: 760, y: 280, checkDir: ['T2', 'JM'] },
    { id: 'JM', kind: 'junction', label: '立管中三通', x: 760, y: 320 },
    { id: 'BU', kind: 'junction', label: '立管上节点', x: 760, y: 100 },
    { id: 'BD', kind: 'junction', label: '立管下节点', x: 760, y: 460 },
    { id: 'T2', kind: 'junction', label: '共用三通', x: 760, y: 380 },

    { id: 'OD', kind: 'outlet', label: '出口 D', x: 870, y: 320 },
    { id: 'OE', kind: 'outlet', label: '出口 E', x: 870, y: 440 },
    { id: 'OF', kind: 'outlet', label: '出口 F（未接线）', x: 700, y: 560 },
  ],
  edges: [
    { id: 'e1', a: 'SH', b: 'C1' },
    { id: 'e2', a: 'C1', b: 'V4' },
    { id: 'e3', a: 'V4', b: 'V5' },
    { id: 'e4', a: 'V5', b: 'BU' },

    { id: 'e5', a: 'SL', b: 'C3' },
    { id: 'e6', a: 'C3', b: 'V7' },
    { id: 'e7', a: 'V7', b: 'V6' },
    { id: 'e8', a: 'V6', b: 'BD' },

    // 立管环路：BU -> JM（向下）被 C2 挡住；T2 -> JM（向上）允许
    { id: 'e9', a: 'BU', b: 'JM' },
    { id: 'e10', a: 'T2', b: 'C2' },
    { id: 'e10b', a: 'C2', b: 'JM' },
    { id: 'e11', a: 'T2', b: 'BD' },

    // 右侧出口：D 接在 C2 下游的中三通，E 接共用三通
    { id: 'e12', a: 'JM', b: 'OD' },
    { id: 'e13', a: 'T2', b: 'OE', waypoints: [{ x: 870, y: 380 }, { x: 870, y: 440 }] },
  ],
  presets: [
    {
      id: 'b-normal',
      title: '正常工况：环路通水',
      valves: {},
      brief: '环路双向供水，注意 C2 只允许自下向上。出口 F 为什么永远没水？',
    },
    {
      id: 'b-reverse',
      title: '检修：上管两个阀全关',
      valves: { V4: 'closed', V5: 'closed' },
      brief: '高区水源被 V4、V5 截断，低区水能不能经 C2 绕到出口 D？',
    },
    {
      id: 'b-lock',
      title: '检修：锁住上管 V4',
      valves: { V4: 'closed' },
      brief: '锁住 V4，目标让出口 D 通水、出口 E 继续隔离。用求解器看看是不是无解——注意 D 的来水必经共用三通 T2。',
    },
  ],
};

export const BOARDS: BoardDef[] = [boardA, boardB];

export const getBoard = (id: string): BoardDef =>
  BOARDS.find((b) => b.id === id) ?? BOARDS[0];
