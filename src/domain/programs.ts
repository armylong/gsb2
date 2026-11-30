import type { Program, StepDefinition } from './types';

const waterSteps: StepDefinition[] = [
  {
    id: 'water-1-ice',
    kicker: '观察 · 固态',
    title: '一块冰',
    body: '冰是固态的水。它有固定的形状，摸起来凉凉的。',
    illustration: 'ice',
    accent: '#45b7d1',
    showLegend: true,
    showAnswer: false,
    legend: '固态 · 水分子排得很紧',
    answer: '冰块吸热之后会变成什么？答案：会融化成液态的水。',
  },
  {
    id: 'water-2-melt',
    kicker: '变化 · 熔化',
    title: '冰化成水',
    body: '冰块从周围吸收热量，慢慢融化成可以流动的液态水。',
    illustration: 'water',
    accent: '#277da1',
    showLegend: true,
    showAnswer: false,
    legend: '固态 → 液态 · 需要吸热',
    answer: '熔化需要吸收热量，所以冰放在手心里会越来越小。',
  },
  {
    id: 'water-3-boil',
    kicker: '变化 · 汽化',
    title: '水变成水蒸气',
    body: '水加热到沸腾，会变成看不见的水蒸气，跑到空气里。',
    illustration: 'steam',
    accent: '#f8961e',
    showLegend: false,
    showAnswer: true,
    legend: '液态 → 气态 · 水蒸气看不见',
    answer: '我们看到的“白气”其实是水蒸气遇冷后形成的小水滴。',
  },
  {
    id: 'water-4-condense',
    kicker: '变化 · 凝结',
    title: '再变回水',
    body: '水蒸气遇到冷的表面，会凝结成小水滴，又变回液态。',
    illustration: 'condense',
    accent: '#577590',
    showLegend: true,
    showAnswer: true,
    legend: '气态 → 液态 · 遇冷凝结',
    answer: '冰、水、水蒸气来回变化，这就是水的循环。',
  },
];

const colorSteps: StepDefinition[] = [
  {
    id: 'color-1-orange',
    kicker: '实验 · 暖色',
    title: '红 + 黄',
    body: '红色和黄色混在一起，会调出明亮的橙色。',
    illustration: 'mix-orange',
    accent: '#f77f00',
    showLegend: true,
    showAnswer: false,
    legend: '红 + 黄 → 橙',
    answer: '如果把黄色的比例调多一些，橙色会变得更浅。',
  },
  {
    id: 'color-2-green',
    kicker: '实验 · 自然色',
    title: '蓝 + 黄',
    body: '蓝色和黄色混在一起，会得到清新的绿色。',
    illustration: 'mix-green',
    accent: '#2a9d8f',
    showLegend: true,
    showAnswer: false,
    legend: '蓝 + 黄 → 绿',
    answer: '绿色是黄色和蓝色共同“合作”的结果。',
  },
  {
    id: 'color-3-purple',
    kicker: '实验 · 冷色',
    title: '红 + 蓝',
    body: '红色和蓝色混在一起，会变成神秘的紫色。',
    illustration: 'mix-purple',
    accent: '#7b2cbf',
    showLegend: true,
    showAnswer: true,
    legend: '红 + 蓝 → 紫',
    answer: '三原色两两相混，可以得到橙、绿、紫三种间色。',
  },
];

export const PROGRAMS: Program[] = [
  {
    id: 'water-cycle',
    title: '水的三态变化',
    subtitle: '冰、水、水蒸气之间的来回旅行',
    badge: '可倒回',
    mode: 'rewind',
    description:
      '适合边讲边回看：翻到前面任意一步重新发布，展示端会跟着回到那一步。第 3 步之后可以倒回第 2 步，对比液态和气态。',
    accent: '#277da1',
    steps: waterSteps,
  },
  {
    id: 'color-mix',
    title: '颜色的混合',
    subtitle: '两种颜色相遇，会变出第三种颜色',
    badge: '可改图例',
    mode: 'legend-edit',
    description:
      '适合发布后补充说明：先发布画面，再修改本步图例文字，再按一次「推送到展示端」，展示端会在同一画面上升级说明。',
    accent: '#e76f51',
    steps: colorSteps,
  },
];

export const DEFAULT_PROGRAM_ID = PROGRAMS[0].id;
export const DEFAULT_SHOW_ID = '101';

export function getProgram(programId: string | null | undefined): Program {
  return PROGRAMS.find((program) => program.id === programId) ?? PROGRAMS[0];
}

export function getStepByIndex(program: Program, index: number): StepDefinition {
  const clamped = Math.min(Math.max(index, 0), program.steps.length - 1);
  return program.steps[clamped];
}

export function getStepIndex(program: Program, stepId: string | null | undefined): number {
  const index = program.steps.findIndex((step) => step.id === stepId);
  return index >= 0 ? index : 0;
}
