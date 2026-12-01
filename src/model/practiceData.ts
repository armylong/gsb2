import type { TimetableData, Train, TrainStop, TrackChoice } from './types'
import { parseHM } from './time'

const hm = parseHM

function st(stationId: string, arrive: string, depart?: string, track: TrackChoice | null = null): TrainStop {
  const a = hm(arrive)!
  return { stationId, arrive: a, depart: depart === undefined ? a : hm(depart)!, track }
}

const stations = [
  { id: 's1', name: '枫港镇', capacity: 1, hasSiding: false },
  { id: 's2', name: '柳桥会让站', capacity: 2, hasSiding: true },
  { id: 's3', name: '杉岭垭口', capacity: 1, hasSiding: false },
  { id: 's4', name: '鹤湾会让站', capacity: 2, hasSiding: true },
  { id: 's5', name: '松林埠（尽头折返）', capacity: 2, hasSiding: true },
]

// ---------- 练习一：可正常交会，初始零冲突 ----------
const trainsA: Train[] = [
  {
    id: 'a-6101', code: '6101', direction: 'down', equipment: 'L-01', turnMin: 0, colorSlot: 1,
    stops: [
      st('s1', '08:00', '08:00'),
      st('s2', '08:10', '08:25', 'siding'),
      st('s3', '08:35', '08:36'),
      st('s4', '08:46', '08:48'),
      st('s5', '08:58'),
    ],
  },
  {
    id: 'a-6102', code: '6102', direction: 'up', equipment: 'L-02', turnMin: 0, colorSlot: 2,
    stops: [
      st('s5', '07:45', '07:45'),
      st('s4', '07:55', '07:55'),
      st('s3', '08:07', '08:08'),
      st('s2', '08:18', '08:20', 'main'),
      st('s1', '08:30'),
    ],
  },
  {
    id: 'a-6103', code: '6103', direction: 'down', equipment: 'L-03', turnMin: 0, colorSlot: 3,
    stops: [
      st('s1', '09:00', '09:00'),
      st('s2', '09:10', '09:12'),
      st('s3', '09:22', '09:23'),
      st('s4', '09:33', '09:40', 'siding'),
      st('s5', '09:50'),
    ],
  },
  {
    id: 'a-6104', code: '6104', direction: 'up', equipment: 'L-04', turnMin: 0, colorSlot: 4,
    stops: [
      st('s5', '09:05', '09:05'),
      st('s4', '09:15', '09:35', 'main'),
      st('s3', '09:45', '09:46'),
      st('s2', '09:56', '09:57'),
      st('s1', '10:07'),
    ],
  },
  // 同一辆模型车 L-05：6105 到尽头站后折返开 6106
  {
    id: 'a-6105', code: '6105', direction: 'down', equipment: 'L-05', turnMin: 8, colorSlot: 5,
    stops: [
      st('s1', '10:10', '10:10'),
      st('s2', '10:20', '10:22'),
      st('s3', '10:32', '10:33'),
      st('s4', '10:43', '10:45'),
      st('s5', '10:55'),
    ],
  },
  {
    id: 'a-6106', code: '6106', direction: 'up', equipment: 'L-05', turnMin: 0, colorSlot: 5,
    stops: [
      st('s5', '11:05', '11:05'),
      st('s4', '11:15', '11:17'),
      st('s3', '11:27', '11:28'),
      st('s2', '11:38', '11:40'),
      st('s1', '11:50'),
    ],
  },
]

export const datasetA: TimetableData = {
  stations,
  trains: trainsA,
  headwayMin: 3,
  brief: '练习一：标准会让运行图。初始状态零冲突，6103 在鹤湾站进副线等 6104 通过，6105/6106 由同一辆模型车 L-05 折返。',
  hints: [
    '点开 6105 的折线，把柳桥会让站的停留时间拉长，看松林埠的折返余量怎么变小（只提示 6106，不自动改点）。',
    '把 6103 在鹤湾的副线改回主线，观察站内冲突；再试着把它安排到没有副线的杉岭垭口，会收到条件不允许的提示。',
    '拖动 6101 的顶点压近 6103，观察同向追踪间隔冲突与相向冲突的区别。',
  ],
}

// ---------- 练习二：初始零冲突，拖过整点后才暴露冲突 ----------
const trainsB: Train[] = [
  {
    id: 'b-7201', code: '7201', direction: 'down', equipment: 'L-11', turnMin: 0, colorSlot: 1,
    stops: [
      st('s1', '09:40', '09:40'),
      st('s2', '09:50', '10:08', 'siding'),
      st('s3', '10:18', '10:19'),
      st('s4', '10:29', '10:31'),
      st('s5', '10:41'),
    ],
  },
  {
    id: 'b-7202', code: '7202', direction: 'up', equipment: 'L-12', turnMin: 0, colorSlot: 2,
    stops: [
      st('s5', '09:30', '09:30'),
      st('s4', '09:40', '09:42'),
      st('s3', '09:52', '09:53'),
      st('s2', '10:03', '10:05', 'main'),
      st('s1', '10:15'),
    ],
  },
  {
    id: 'b-7203', code: '7203', direction: 'down', equipment: 'L-13', turnMin: 0, colorSlot: 3,
    stops: [
      st('s1', '10:15', '10:15'),
      st('s2', '10:25', '10:27'),
      st('s3', '10:37', '10:38'),
      st('s4', '10:48', '10:50'),
      st('s5', '11:00'),
    ],
  },
  {
    id: 'b-7204', code: '7204', direction: 'up', equipment: 'L-14', turnMin: 0, colorSlot: 4,
    stops: [
      st('s5', '10:10', '10:10'),
      st('s4', '10:20', '10:50', 'siding'),
      st('s3', '11:00', '11:01'),
      st('s2', '11:11', '11:13'),
      st('s1', '11:23'),
    ],
  },
  // 同一辆模型车 L-15：7205 尽头站折返开 7206，只留 12 分钟掉头
  {
    id: 'b-7205', code: '7205', direction: 'down', equipment: 'L-15', turnMin: 10, colorSlot: 5,
    stops: [
      st('s1', '11:30', '11:30'),
      st('s2', '11:40', '11:42'),
      st('s3', '11:52', '11:53'),
      st('s4', '12:03', '12:05'),
      st('s5', '12:15'),
    ],
  },
  {
    id: 'b-7206', code: '7206', direction: 'up', equipment: 'L-15', turnMin: 0, colorSlot: 5,
    stops: [
      st('s5', '12:27', '12:27'),
      st('s4', '12:37', '12:39'),
      st('s3', '12:49', '12:50'),
      st('s2', '13:00', '13:02'),
      st('s1', '13:12'),
    ],
  },
]

export const datasetB: TimetableData = {
  stations,
  trains: trainsB,
  headwayMin: 3,
  brief: '练习二：表面松弛的运行图，所有冲突都要把车拖过整点才会出现。7201 在柳桥副线等 7202，7204 在鹤湾副线长时间等待。',
  hints: [
    '把 7201 在柳桥的停留拖长约 20 分钟以上：先压到同向 7203 的追踪间隔，继续拖会在 11 点前后与 7204 在杉岭—鹤湾区间相向碰面。',
    '拖 7203 在柳桥的停留约 23 分钟，让它 11:00 之后才进杉岭垭口：那里只有一个位置，会与 7204 发生站内冲突。',
    '拖晚 7205 任意一站 3 分钟，松林埠的 10 分钟折返余量就不够了，7206 会收到提示但时刻不被自动修改。',
  ],
}

export const practiceSets: Record<'A' | 'B', TimetableData> = {
  A: structuredClone(datasetA),
  B: structuredClone(datasetB),
}
