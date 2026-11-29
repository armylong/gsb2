import type {
  ReviewStatus,
  RuleSet,
  Scenario,
  ScoreComponent,
  Team,
  TieBreakItem,
} from '../types'

/**
 * 紧凑写法：row 按 components 顺序，每行按 judges 顺序；null=漏填。
 * 整轮缺席的评委对应的列保持 null，渲染层靠评委状态区分“缺席”和“漏填”。
 */
function buildTeam(
  id: string,
  name: string,
  side: Team['side'],
  components: ScoreComponent[],
  judges: { id: string }[],
  rows: (number | null)[][],
): Team {
  const scores: Team['scores'] = {}
  components.forEach((c, ci) => {
    scores[c.id] = {}
    judges.forEach((j, ji) => {
      scores[c.id][j.id] = rows[ci]?.[ji] ?? null
    })
  })
  return { id, name, side, scores }
}

const COMPONENTS: ScoreComponent[] = [
  { id: 'c1', name: '审题论证', maxScore: 100 },
  { id: 'c2', name: '辩驳攻防', maxScore: 100 },
  { id: 'c3', name: '临场表达', maxScore: 100 },
  { id: 'c4', name: '团队配合', maxScore: 100 },
]

const TIE_ITEMS: TieBreakItem[] = [
  { id: 't1', name: '加赛·自由辩论', maxScore: 40 },
  { id: 't2', name: '加赛·总结陈词', maxScore: 40 },
  { id: 't3', name: '加赛·评委印象', maxScore: 40 },
]

const BASE_RULES: RuleSet = {
  dropHigh: 1,
  dropLow: 1,
  // 有效评委分至少 4 份；去高去低后至少保留 2 份（4 评委场景正好压线通过）
  minValidJudges: 4,
  minRetained: 2,
  tieBreakOrder: ['t1', 't2', 't3'],
}

// ---------------- 赛例一：常规轮次 + 当轮特例 ----------------

const s1Judges = [
  { id: 'j1', name: '评委一', status: 'present' as const },
  { id: 'j2', name: '评委二', status: 'present' as const },
  { id: 'j3', name: '评委三', status: 'present' as const },
  { id: 'j4', name: '评委四', status: 'present' as const },
  { id: 'j5', name: '评委五', status: 'present' as const },
]

const s1a = buildTeam('t1a', '星辰队', '正方', COMPONENTS, s1Judges, [
  [82, 88, 79, 85, 90],
  [76, 84, 81, 78, 86],
  [88, 91, 85, 80, 87],
  [83, 79, 90, 84, 81],
])
const s1b = buildTeam('t1b', '山海队', '反方', COMPONENTS, s1Judges, [
  [85, 80, 92, 78, 87],
  [89, 83, 77, 91, 84],
  [81, 86, 90, 84, 79],
  [92, 78, 85, 88, 82],
])
const s1c = buildTeam('t1c', '听风队', '正方', COMPONENTS, s1Judges, [
  [84, 77, 90, 81, 86], // 5 份齐全
  [null, 82, 75, 88, 80], // j1 在场但漏填“辩驳攻防”这一项
  [87, 83, 79, 91, 85],
  [80, 86, 84, 78, 89],
])
const s1d = buildTeam('t1d', '观澜队', '反方', COMPONENTS, s1Judges, [
  [88, 81, 93, 85, 79],
  [85, 90, 82, 77, 88],
  [91, 84, 87, 80, 86],
  [83, 89, 78, 92, 85],
])

const scenario1: Scenario = {
  id: 's1',
  name: '赛例一 · 初赛 A 组（含当轮特例）',
  description:
    '第一场五名评委全部在场，为常规复核；第二场评委五整轮缺席，且听风队有一项漏填（不是 0 分）。该场启用当轮特例：4 位评委时不再去高去低，但漏填项因有效分不足 4 份仍标待定。',
  judges: s1Judges.map((j) => ({ ...j })),
  components: COMPONENTS,
  tieBreakItems: TIE_ITEMS,
  teams: [s1a, s1b, s1c, s1d],
  baseRules: BASE_RULES,
  matches: [
    {
      id: 'm11',
      name: '初赛 A 组 · 第一场',
      motion: '当代年轻人更应该先攒钱还是先投资自己',
      teamIds: ['t1a', 't1b'],
      tieSeeds: {
        t1a: { t1: 32, t2: 30, t3: 33 },
        t1b: { t1: 35, t2: 29, t3: 31 },
      },
      absentJudgeIds: [],
      override: null,
    },
    {
      id: 'm12',
      name: '初赛 A 组 · 第二场',
      motion: '人工智能发展对人类就业是机遇大于挑战',
      teamIds: ['t1c', 't1d'],
      tieSeeds: {
        t1c: { t1: null, t2: 28, t3: 30 },
        t1d: { t1: 33, t2: 31, t3: 29 },
      },
      absentJudgeIds: ['j5'],
      override: {
        dropHigh: 0,
        dropLow: 0,
        minValidJudges: 4,
        minRetained: 2,
        reason: '评委五整轮缺席，当场仅 4 位有效评委：若仍按共用规则去高去低，保留分只剩 2 份压线；经裁判长确认本场不去最高最低，改取 4 人均值。注意漏填项有效分仍不足 4 份，继续待定',
      },
    },
  ],
}

// ---------------- 赛例二：缺席导致暂定 + 已核场次保持不变 ----------------

const s2Judges = [
  { id: 'j1', name: '评委一', status: 'present' as const },
  { id: 'j2', name: '评委二', status: 'present' as const },
  { id: 'j3', name: '评委三', status: 'present' as const },
  { id: 'j4', name: '评委四', status: 'present' as const },
  { id: 'j5', name: '评委五', status: 'present' as const },
]

const s2a = buildTeam('t2a', '北辰队', '正方', COMPONENTS, s2Judges, [
  [83, 87, 79, 85, null],
  [null, 82, 76, 88, null], // 漏填一项 + 缺席 → 有效 3 份
  [88, 84, 91, 80, null],
  [81, 90, 85, 83, null],
])
const s2b = buildTeam('t2b', '南屿队', '反方', COMPONENTS, s2Judges, [
  [86, 80, 92, 84, null],
  [85, 89, 78, 83, null],
  [79, 86, 90, 85, null],
  [91, 82, 87, 78, null],
])
const s2c = buildTeam('t2c', '临川队', '正方', COMPONENTS, s2Judges, [
  [84, 88, 81, 86, null],
  [80, 85, 89, 82, null],
  [87, 79, 84, 91, null],
  [83, 90, 77, 86, null],
])
const s2d = buildTeam('t2d', '望舒队', '反方', COMPONENTS, s2Judges, [
  [89, 82, 85, 80, null],
  [84, 91, 83, 78, null],
  [90, 86, 79, 87, null],
  [81, 85, 88, 84, null],
])

const scenario2: Scenario = {
  id: 's2',
  name: '赛例二 · 复赛（缺席暂定示例）',
  description:
    '评委五整轮缺席。第一场裁判长维持去高去低口径，4 位评委去掉最高最低后保留份数不足，叠加北辰队单项漏填，排序保持“暂定”；第二场 4 位评委分数齐全，按共用规则去高去低后保留 2 份（达到下限）正常出正式结果，并预置为已复核，可验证改规则后已核场次不被重确认（冻结场次更不受影响）。',
  judges: s2Judges,
  components: COMPONENTS,
  tieBreakItems: TIE_ITEMS,
  teams: [s2a, s2b, s2c, s2d],
  baseRules: BASE_RULES,
  matches: [
    {
      id: 'm21',
      name: '复赛 · 第一场',
      motion: '城市发展应当优先保护老城区还是建设新城区',
      teamIds: ['t2a', 't2b'],
      tieSeeds: {
        t2a: { t1: 30, t2: null, t3: 32 },
        t2b: { t1: 34, t2: 31, t3: 29 },
      },
      absentJudgeIds: ['j5'],
      override: {
        dropHigh: 1,
        dropLow: 1,
        minValidJudges: 3,
        minRetained: 3,
        reason: '裁判长要求本场维持去高去低且把最少保留份数提高到 3：4 位评委去掉最高最低后只剩 2 份，低于该场下限，因此正常分项也标待定；北辰队另有单项漏填，有效分更少，本场排序维持暂定等待人工裁定',
      },
    },
    {
      id: 'm22',
      name: '复赛 · 第二场',
      motion: '信息碎片化提升还是降低了当代人的认知水平',
      teamIds: ['t2c', 't2d'],
      tieSeeds: {
        t2c: { t1: 33, t2: 30, t3: 34 },
        t2d: { t1: 31, t2: 33, t3: 30 },
      },
      absentJudgeIds: ['j5'],
      override: null,
    },
  ],
}

// ---------------- 赛例三：确实同分，逐项试算加赛分 ----------------

const s3Judges = [
  { id: 'j1', name: '评委一', status: 'present' as const },
  { id: 'j2', name: '评委二', status: 'present' as const },
  { id: 'j3', name: '评委三', status: 'present' as const },
  { id: 'j4', name: '评委四', status: 'present' as const },
  { id: 'j5', name: '评委五', status: 'present' as const },
]

// 两队每个分项去掉最高最低后的保留分均值完全相同 → 总分同分
const s3a = buildTeam('t3a', '云起队', '正方', COMPONENTS, s3Judges, [
  [80, 84, 86, 88, 90], // 保留 84/86/88 = 86
  [75, 79, 81, 83, 85], // 81
  [90, 88, 86, 84, 82], // 86
  [70, 74, 76, 78, 80], // 76
])
const s3b = buildTeam('t3b', '鸣涧队', '反方', COMPONENTS, s3Judges, [
  [82, 84, 86, 88, 88], // 保留 84/86/88 = 86
  [77, 79, 81, 83, 83], // 81
  [88, 88, 86, 84, 84], // 86
  [72, 74, 76, 78, 78], // 76
])

const scenario3: Scenario = {
  id: 's3',
  name: '赛例三 · 决赛（正式同分 + 加赛试算）',
  description:
    '两队四个分项去掉最高最低后的均值逐项相同，总分 329 分完全一致，属于正式同分。在加赛面板按指定次序试算：第一项自由辩论即分出先后；把云起队第一项改成与鸣涧队相同后，会继续并列到第二项才分出；全填成一样则三项用尽仍并列。可从总分一路点回评委原分。',
  judges: s3Judges,
  components: COMPONENTS,
  tieBreakItems: TIE_ITEMS,
  teams: [s3a, s3b],
  baseRules: BASE_RULES,
  matches: [
    {
      id: 'm31',
      name: '决赛 · 总冠军战',
      motion: '躺平是年轻人的生活解药还是困境',
      teamIds: ['t3a', 't3b'],
      tieSeeds: {
        t3a: { t1: 32, t2: 30, t3: 33 },
        t3b: { t1: 35, t2: 33, t3: 31 },
      },
      absentJudgeIds: [],
      override: null,
    },
  ],
}

export const SCENARIOS: Scenario[] = [scenario1, scenario2, scenario3]

/** 某赛例的初始持久化状态 */
export function initialScenarioState(scenario: Scenario) {
  const tieSeeds: Record<
    string,
    Record<string, Record<string, number | null>>
  > = {}
  const reviews: Record<string, ReviewStatus> = {}
  for (const m of scenario.matches) {
    tieSeeds[m.id] = m.tieSeeds
    reviews[m.id] = 'pending'
  }
  // 赛例二第二场预置为已复核，演示“其他已核场次不用重确认”
  if (scenario.id === 's2') reviews.m22 = 'confirmed'
  return {
    rules: structuredClone(scenario.baseRules),
    corrections: [],
    reviews,
    tieSeeds,
    freezes: {},
  }
}
