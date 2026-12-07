import type { Delivery, ExitClosure, Lane, Spec } from './sim/types';

export interface Scenario {
  id: string;
  name: string;
  blurb: string;
  spec: Spec;
}

function pack(lane: Lane, step: number, tag: number): Delivery {
  return { id: `${lane}${step}-${tag}`, lane, tag, step };
}

const pairFlowDeliveries: Delivery[] = [
  pack('A', 1, 2), pack('A', 2, 4), pack('A', 3, 6),
  pack('A', 4, 8), pack('A', 5, 10), pack('A', 6, 12),
  pack('B', 1, 1), pack('B', 2, 3), pack('B', 3, 5),
  pack('B', 4, 7), pack('B', 5, 9), pack('B', 6, 11),
];

const e0Closure: ExitClosure[] = [
  { id: 'C1', exit: 'E0', fromStep: 10, toStep: 12 },
  { id: 'C2', exit: 'E0', fromStep: 15, toStep: 17 },
];

const aEvenDeliveries: Delivery[] = [
  pack('B', 1, 1), pack('B', 2, 3), pack('B', 3, 5),
  pack('A', 4, 2), pack('A', 5, 4), pack('A', 6, 6),
  pack('A', 7, 8), pack('A', 8, 10), pack('A', 9, 12),
];

export const SCENARIOS: Scenario[] = [
  {
    id: 'pair-flow',
    name: '交错并流（无封闭）',
    blurb:
      '两端第 1–6 步各同刻投放 6 件，两条带每步都有货到汇合口。' +
      '固定优先时 B 侧每件都要为 A 让行；轮流时两侧分摊等待，可直接比较每件牌的入口/带上等待。',
    spec: {
      mode: 'alternate',
      horizon: 30,
      deliveries: pairFlowDeliveries,
      closures: [],
      initialNextSide: 'A',
    },
  },
  {
    id: 'e0-closure',
    name: 'E0 先关后开再关（10–12、15–17）',
    blurb:
      '两带持续来货，E0 封闭两次再恢复。堵塞沿主干传回两条支路。' +
      '这组里固定优先的总等待明显多于轮流：B 侧一直被压住，A 侧恢复后轮流能更快放货。',
    spec: {
      mode: 'alternate',
      horizon: 34,
      deliveries: pairFlowDeliveries,
      closures: e0Closure,
      initialNextSide: 'A',
    },
  },
  {
    id: 'e1-still-flowing',
    name: 'A 侧卡在 E0，E1 仍照常走货',
    blurb:
      'B 侧先到三件奇数牌，E0 从第 10 步封闭到第 16 步。' +
      '封闭期间奇数牌仍从 E1 离场；随后 A 侧偶数牌把主干堵死，堵塞最终卡住 A 侧直到第 16 步恢复。',
    spec: {
      mode: 'alternate',
      horizon: 30,
      deliveries: aEvenDeliveries,
      closures: [{ id: 'C1', exit: 'E0', fromStep: 10, toStep: 16 }],
      initialNextSide: 'B',
    },
  },
  {
    id: 'entry-squeeze',
    name: '入口投递过密（排队）',
    blurb:
      'A 侧第 1 步同刻投 4 件，入口格只容一件，其余按先后在入口等待；B 侧也同刻投 2 件。' +
      '可在暂停时给后几步补一件，观察排队如何顺延。',
    spec: {
      mode: 'alternate',
      horizon: 22,
      deliveries: [
        pack('A', 1, 2), pack('A', 1, 4), pack('A', 1, 6), pack('A', 1, 8),
        pack('B', 1, 1), pack('B', 1, 3),
      ],
      closures: [],
      initialNextSide: 'A',
    },
  },
];

export function scenarioById(id: string): Scenario {
  return SCENARIOS.find((s) => s.id === id) ?? SCENARIOS[0];
}

export function cloneSpec(spec: Spec, mode: Spec['mode'] = spec.mode): Spec {
  return {
    ...spec,
    mode,
    deliveries: spec.deliveries.map((d) => ({ ...d })),
    closures: spec.closures.map((c) => ({ ...c })),
    initialNextSide: spec.initialNextSide,
  };
}
