import { buildRecordReasons } from './explain'
import type { RoundRecord, Student } from './types'

/** 内置 12 位同学（全部为假名），熟悉程度 1~5 级各不相同 */
export const STUDENTS: Student[] = [
  { id: 's1', name: '林小满', level: 4, tag: '朗读流畅，自带节奏' },
  { id: 's2', name: '陈墨', level: 2, tag: '一开口容易紧张' },
  { id: 's3', name: '赵一鸣', level: 5, tag: '声音洪亮，敢领读' },
  { id: 's4', name: '苏晓棠', level: 3, tag: '节奏稳，很少抢拍' },
  { id: 's5', name: '周屿', level: 1, tag: '这学期刚加入' },
  { id: 's6', name: '吴迪', level: 4, tag: '反应快，偶尔抢拍' },
  { id: 's7', name: '郑好', level: 2, tag: '字音准，声音偏轻' },
  { id: 's8', name: '王梓萱', level: 3, tag: '感情足，音量偏小' },
  { id: 's9', name: '冯远', level: 5, tag: '领读经验最多' },
  { id: 's10', name: '褚恬', level: 2, tag: '容易怯场' },
  { id: 's11', name: '卫然', level: 3, tag: '爱接话，接读顺' },
  { id: 's12', name: '蒋欣', level: 4, tag: '表情到位，语感好' },
]

export const STUDENT_MAP: Map<string, Student> = new Map(STUDENTS.map((s) => [s.id, s]))

export const ALL_STUDENT_IDS: string[] = STUDENTS.map((s) => s.id)

/**
 * 内置的最近两轮练习（均已确认归档）。
 * 第一轮 6 对；第二轮刻意保留「林小满↔陈墨」这一重复对并交换位置，
 * 其余全部换新组合，方便演示「避开历史配对」与「位置机会」。
 */
function buildSeedRecords(): RoundRecord[] {
  const round1Pairs = [
    { lead: 's1', respond: 's2' }, // 林小满 起读 → 陈墨 接读
    { lead: 's3', respond: 's5' }, // 赵一鸣 → 周屿
    { lead: 's4', respond: 's7' }, // 苏晓棠 → 郑好
    { lead: 's6', respond: 's8' }, // 吴迪 → 王梓萱
    { lead: 's9', respond: 's10' }, // 冯远 → 褚恬
    { lead: 's11', respond: 's12' }, // 卫然 → 蒋欣
  ]

  const round1: RoundRecord = {
    id: 'seed-round-1',
    title: '上周 · 第一轮',
    dateLabel: '11月24日 周一',
    seeded: true,
    seed: 1101,
    participantIds: ALL_STUDENT_IDS.slice(),
    pairs: round1Pairs,
    summary: '12 人全部参与，分成 6 组；由更熟练的同学起读定节奏，稍生疏的同学接读跟练。',
    reasons: buildRecordReasons(STUDENTS, round1Pairs, [], {
      seed: 1101,
      ruleLines: ['内置示例：12 位同学全部参与，当时没有额外的必同组或错开约定。'],
    }),
  }

  const round2Pairs = [
    { lead: 's2', respond: 's1' }, // 陈墨 → 林小满（同一对，交换位置）
    { lead: 's3', respond: 's12' }, // 赵一鸣 → 蒋欣
    { lead: 's6', respond: 's4' }, // 吴迪 → 苏晓棠
    { lead: 's11', respond: 's8' }, // 卫然 → 王梓萱
    { lead: 's7', respond: 's10' }, // 郑好 → 褚恬
    { lead: 's5', respond: 's9' }, // 周屿 → 冯远
  ]

  const round2: RoundRecord = {
    id: 'seed-round-2',
    title: '上周 · 第二轮',
    dateLabel: '11月27日 周四',
    seeded: true,
    seed: 1102,
    participantIds: ALL_STUDENT_IDS.slice(),
    pairs: round2Pairs,
    summary:
      '尽量换成新组合：5 对是全新搭配；林小满和陈墨这对延续，但两人交换起读/接读，补上各自没练过的位置。',
    reasons: buildRecordReasons(STUDENTS, round2Pairs, [round1], {
      seed: 1102,
      ruleLines: [
        '内置示例：12 位同学全部参与；排法以第一轮记录为避重依据，同时优先安排位置轮换。',
        '林小满↔陈墨 与第一轮是同一对，属于刻意保留的约定式组合，本轮通过交换位置让两人都练到两个位置。',
      ],
    }),
  }

  return [round1, round2]
}

export const SEED_RECORDS: RoundRecord[] = buildSeedRecords()

/** 本地存储键 */
export const STORAGE_KEY = 'duanju-pairing-workshop-v1'
