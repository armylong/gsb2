import type { Exercise } from '../types'

// 虚构地点：云泽湿地（练习一）与 云泽湿地·补报（练习二）共用同一套片区
const zones = [
  { id: 'north-reed', name: '北芦苇荡', x: 22, y: 18 },
  { id: 'east-mud', name: '东滩涂', x: 78, y: 26 },
  { id: 'center-lake', name: '中心浅湖', x: 48, y: 52 },
  { id: 'west-wood', name: '西林地', x: 16, y: 74 },
  { id: 'south-grass', name: '南草洲', x: 66, y: 84 },
]

// 片区间最短飞行用时（分钟）
const travelMin: Record<string, number> = {
  'east-mud|north-reed': 25,
  'center-lake|north-reed': 12,
  'center-lake|east-mud': 15,
  'north-reed|west-wood': 20,
  'east-mud|west-wood': 45,
  'center-lake|west-wood': 14,
  'center-lake|south-grass': 16,
  'east-mud|south-grass': 22,
  'north-reed|south-grass': 38,
  'south-grass|west-wood': 24,
}

// ---------------------------------------------------------------------------
// 练习一：三条相似但互斥的记录
// R-01 与 R-02 像同一群（标记相同、时间衔接得上）；
// R-02 与 R-03 也像（数量、部分标记重叠）；
// 但 R-01 与 R-03 时段重叠却分处不同片区，物理上不可能是同一群。
// 系统应给出两个候选组 {R-01,R-02} 与 {R-02,R-03}，而不是把三条并成一群。
// ---------------------------------------------------------------------------
const exercise1: Exercise = {
  id: 'ex1',
  title: '练习一：三条相似但互斥的记录',
  brief:
    '三组在同一天上午各报了一次斑嘴鸭群。两两之间都有相似之处，但 R-01 与 R-03 时段重叠、片区不同，不可能为同一群。请判断到底有几群。',
  zones,
  travelMin,
  records: [
    {
      id: 'R-01',
      observer: '甲组',
      zoneId: 'north-reed',
      startMin: 30, // 06:30
      endMin: 70, // 07:10
      countMin: 18,
      countMax: 25,
      marks: ['白色眉纹', '左翼缺羽个体', '群尾有1只亚成'],
      note: '群体沿芦苇边缘向北移动',
    },
    {
      id: 'R-02',
      observer: '乙组',
      zoneId: 'center-lake',
      startMin: 95, // 07:35，距 R-01 结束 25 分钟 ≥ 飞行 12 分钟
      endMin: 130,
      countMin: 20,
      countMax: 28,
      marks: ['白色眉纹', '左翼缺羽个体'],
      note: '在浅湖中央集群觅食',
    },
    {
      id: 'R-03',
      observer: '丙组',
      zoneId: 'east-mud',
      startMin: 40, // 06:40，与 R-01 时段重叠且不同片区 → 互斥；07:20 结束，距 R-02 开始 15 分钟刚好够飞行
      endMin: 80,
      countMin: 22,
      countMax: 30,
      marks: ['白色眉纹', '群体偏嘈杂'],
      note: '滩涂边缘活动，未靠近芦苇荡',
    },
  ],
}

// ---------------------------------------------------------------------------
// 练习二：补报改变数量范围
// 先到的四条记录可较稳地归成两群；补报 R-15 到达后，
// 南草洲那群的数量范围被拉高（补报计数更高且时段衔接），
// 重跑建议时先前人工确认应保留，只提示变化。
// ---------------------------------------------------------------------------
const exercise2: Exercise = {
  id: 'ex2',
  title: '练习二：补报改变范围',
  brief:
    '上午四条记录初步可归为两群。核对途中收到一条补报（R-15），它的计数更高且与既有记录时段衔接。点"补报到达"把 R-15 加入，再重跑建议，观察已确认群的数量范围如何变化。',
  zones,
  travelMin,
  records: [
    {
      id: 'R-11',
      observer: '甲组',
      zoneId: 'west-wood',
      startMin: 20,
      endMin: 55,
      countMin: 8,
      countMax: 12,
      marks: ['橙黄色喙', '林间短促鸣声'],
    },
    {
      id: 'R-12',
      observer: '乙组',
      zoneId: 'center-lake',
      startMin: 75, // 距 R-11 结束 20 分钟 ≥ 飞行 14 分钟
      endMin: 105,
      countMin: 9,
      countMax: 14,
      marks: ['橙黄色喙'],
    },
    {
      id: 'R-13',
      observer: '丙组',
      zoneId: 'south-grass',
      startMin: 40,
      endMin: 80,
      countMin: 30,
      countMax: 40,
      marks: ['白色腰斑', '起飞时呈V字'],
    },
    {
      id: 'R-14',
      observer: '丁组',
      zoneId: 'east-mud',
      startMin: 105, // 距 R-13 结束 25 分钟 ≥ 飞行 22 分钟
      endMin: 140,
      countMin: 28,
      countMax: 38,
      marks: ['白色腰斑'],
    },
  ],
  lateRecords: [
    {
      id: 'R-15',
      observer: '戊组（补报）',
      zoneId: 'south-grass',
      startMin: 85, // 紧接 R-13 之后、与 R-14 并行但不同片区
      endMin: 100,
      countMin: 45,
      countMax: 60,
      marks: ['白色腰斑', '起飞时呈V字', '群体分前后两波'],
      note: '补报：当时在南草洲另一侧，看到更大的群体',
      isLateReport: true,
    },
  ],
}

export const exercises: Exercise[] = [exercise1, exercise2]
