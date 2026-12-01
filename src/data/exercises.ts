import type { ValveStates } from '../types';

export interface Exercise {
  id: string;
  boardId: string;
  title: string;
  trap: string;
  /** 起步阀位 */
  setup: Record<string, ValveStates[string]>;
  question: string;
  answer: string;
  /** 引导学生点的出口 */
  focusOutlet: string;
}

export const EXERCISES: Exercise[] = [
  {
    id: 'ex1',
    boardId: 'parallel',
    title: '练习 1 · 关了 V3，出口 C 怎么还有水？',
    trap: '眼睛只盯着被关的那条支路，忘了并联的另一条路也汇到同一出口。',
    setup: { V3: 'closed' },
    question: '下支路阀 V3 已关闭，预测出口 B 和出口 C 分别由谁供水，再点出口核对。',
    answer:
      '出口 B 断水（它只挂在 V3 后）；出口 C 仍由两个水源供水——上支路 V2 是独立的并联路径，在汇合三通 T2 处与下支路合流，关 V3 不影响它。',
    focusOutlet: 'OC',
  },
  {
    id: 'ex2',
    boardId: 'parallel',
    title: '练习 2 · 两个水源、一条母管',
    trap: '以为高区水源被"挡住"就会整体停水，忽略低区水源也接在同一个混合三通上。',
    setup: { V1: 'closed' },
    question: '总阀 V1 关闭，三个出口还有任何一个能来水吗？阻断原因会指向谁？',
    answer:
      '全部无水。高区、低区两个水源都必须经过 V1，阻断原因只列出 V1 这一个关阀——水源数量不等于路径数量。',
    focusOutlet: 'OA',
  },
  {
    id: 'ex3',
    boardId: 'loop',
    title: '练习 3 · 环路救场：上管全断也别怕',
    trap: '看到 V4、V5 两个阀都关着，就断定出口 D 没水，没沿环路往立管方向找。',
    setup: { V4: 'closed', V5: 'closed' },
    question: '上管 V4、V5 全关，低区水怎么走到出口 D？在路径列表里找出那条绕环的路。',
    answer:
      '低区水源 → C3 → V7 → V6 → BD → T2 → C2（自下向上正是它允许的方向）→ 出口 D。环路提供了第二条物理路径，高区水反而到不了。',
    focusOutlet: 'OD',
  },
  {
    id: 'ex4',
    boardId: 'loop',
    title: '练习 4 · 不是阀的问题：出口 F 永远无水',
    trap: '对着一串阀反复开关排查，实际上这个出口压根没有管路。',
    setup: {},
    question: '把所有阀都打开，出口 F 依然无水。它的阻断原因和别的出口有什么不同？',
    answer:
      '原因类别是"根本没接线"，不涉及任何阀。处理方式是补装管路，而不是继续拨阀——先分清接线问题与阀位问题。',
    focusOutlet: 'OF',
  },
  {
    id: 'ex5',
    boardId: 'loop',
    title: '练习 5 · 装反的单向阀：向下的路是假路',
    trap: '在图上看到 BU 到 C2 之间有一根管子，就以为高区水能顺立管下来。',
    setup: { V6: 'closed', V7: 'closed' },
    question: '下管两个阀关闭，高区水能不能经 BU → C2 向下供给出口 E？看阻断原因怎么说。',
    answer:
      '不能。C2 被装反，只允许 T2 → BU（自下向上），向下穿越被判定为"方向反的单向阀"。出口 E 的候选路径都会在 C2 处被拦下。',
    focusOutlet: 'OE',
  },
  {
    id: 'ex6',
    boardId: 'loop',
    title: '练习 6 · 共用三通制造的隔离难题',
    trap: '以为能靠关阀把出口 D 接通、同时让隔壁出口 E 保持隔离，没注意 D 经 C2 的来水全部来自共用三通 T2。',
    setup: { V4: 'closed' },
    question: '锁住 V4，用检修求解器要求：出口 D 通水且出口 E 继续隔离。结果说明什么？',
    answer:
      '无解。V4 关断后高区水到不了立管上方，D 只能靠低区水沿 BD→T2→C2→JM 供给；而水一进 T2 就会同时灌满出口 E，求解器给出"条件互相冲突"。要隔离 E 只能在 T2 与 E 之间加装阀门，靠现有阀位做不到。',
    focusOutlet: 'OD',
  },
];
