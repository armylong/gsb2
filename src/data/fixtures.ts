import type { CategoryId, HandoverRecord, ListVersion } from '../domain/types'

export interface RecordSeed {
  code: string
  category: CategoryId
  name: string
  batch: string
  qty: number
  unit: string
  location: string
  condition: string
  note: string
}

type SeedMap = Record<string, RecordSeed>

/** 稳定 id 留在键上：修订版里记录可能改行号，但 id 不变，确认组据此追源。 */
function records(seed: SeedMap): HandoverRecord[] {
  return Object.entries(seed).map(([id, record]) => ({ ...record, id }))
}

const OUTGOING_V1: SeedMap = {
  'o-card-01': {
    code: 'J-01',
    category: 'access',
    name: '临时门禁卡',
    batch: '2026-11-A',
    qty: 4,
    unit: '张',
    location: '前台北侧抽屉',
    condition: '可用',
    note: '其中 1 张消磁，已报修',
  },
  'o-key-01': {
    code: 'J-02',
    category: 'keys',
    name: '配电间钥匙',
    batch: 'K-12',
    qty: 1,
    unit: '串',
    location: '钥匙柜 3 号钩',
    condition: '完好',
    note: '与配电房登记簿对应',
  },
  'o-radio-01': {
    code: 'J-03',
    category: 'equipment',
    name: '对讲机',
    batch: 'EQ-07',
    qty: 2,
    unit: '台',
    location: '中控台充电座',
    condition: '可用',
    note: '电池已充满',
  },
  'o-paper-01': {
    code: 'J-04',
    category: 'supply',
    name: 'A4 复印纸',
    batch: 'P-0811',
    qty: 5,
    unit: '包',
    location: '打印间下层柜',
    condition: '未拆封',
    note: '借出需登记',
  },
  'o-visitor-01': {
    code: 'J-05',
    category: 'document',
    name: '访客登记表',
    batch: 'D-1201',
    qty: 2,
    unit: '本',
    location: '前台资料架',
    condition: '完好',
    note: '11 月一本已归档',
  },
  'o-night-01': {
    code: 'J-06',
    category: 'task',
    name: '夜间巡查记录',
    batch: 'T-1201',
    qty: 1,
    unit: '份',
    location: '值班台',
    condition: '待签',
    note: '21:00 / 23:00 / 01:00 三巡',
  },
  'o-park-01': {
    code: 'J-07',
    category: 'access',
    name: '员工停车牌',
    batch: 'B-11',
    qty: 3,
    unit: '个',
    location: '前台抽屉',
    condition: '完好',
    note: '其中 2 个对应离职员工',
  },
  'o-cup-01': {
    code: 'J-08',
    category: 'supply',
    name: '一次性纸杯',
    batch: 'S-108',
    qty: 1,
    unit: '条',
    location: '茶水间',
    condition: '未拆封',
    note: '',
  },
}

const INCOMING_V1: SeedMap = {
  'i-card-a-01': {
    code: 'J-01',
    category: 'access',
    name: '临时门禁卡',
    batch: '2026-11-A',
    qty: 2,
    unit: '张',
    location: '前台北侧抽屉',
    condition: '可用',
    note: '内 1 张已消磁',
  },
  'i-card-b-01': {
    code: 'J-02',
    category: 'access',
    name: '临时门禁卡',
    batch: '2026-11-B',
    qty: 2,
    unit: '张',
    location: '前台北侧抽屉',
    condition: '可用',
    note: '另一批次，供外访借用',
  },
  'i-key-01': {
    code: 'J-03',
    category: 'keys',
    name: '配电间钥匙（备用）',
    batch: 'K-12',
    qty: 1,
    unit: '串',
    location: '钥匙柜 3 号钩',
    condition: '完好',
    note: '备用串，标签略旧',
  },
  'i-radio-a-01': {
    code: 'J-04',
    category: 'equipment',
    name: '对讲机',
    batch: 'EQ-07',
    qty: 1,
    unit: '台',
    location: '中控台充电座',
    condition: '可用',
    note: '电池约 80%',
  },
  'i-radio-b-01': {
    code: 'J-05',
    category: 'equipment',
    name: '对讲机',
    batch: 'EQ-07',
    qty: 1,
    unit: '台',
    location: '中控台充电座',
    condition: '可用',
    note: '电池约 60%',
  },
  'i-paper-a-01': {
    code: 'J-06',
    category: 'supply',
    name: 'A4 复印纸',
    batch: 'P-0811',
    qty: 3,
    unit: '包',
    location: '打印间下层柜',
    condition: '未拆封',
    note: '已按领用单点过',
  },
  'i-paper-b-01': {
    code: 'J-07',
    category: 'supply',
    name: 'A4 复印纸',
    batch: 'P-0811',
    qty: 1,
    unit: '包',
    location: '前台文件柜',
    condition: '已拆封',
    note: '前台备用',
  },
  'i-visitor-01': {
    code: 'J-08',
    category: 'document',
    name: '访客登记表',
    batch: 'D-1201',
    qty: 2,
    unit: '本',
    location: '前台资料架',
    condition: '完好',
    note: '与交出清单一致',
  },
  'i-night-01': {
    code: 'J-09',
    category: 'task',
    name: '夜间巡查记录',
    batch: 'T-1201',
    qty: 1,
    unit: '份',
    location: '值班台',
    condition: '待签',
    note: '已标注两巡时间',
  },
  'i-lost-01': {
    code: 'J-10',
    category: 'task',
    name: '遗失物待领（雨伞）',
    batch: 'L-01',
    qty: 1,
    unit: '件',
    location: '前台失物柜',
    condition: '待认领',
    note: '仅接收方新增',
  },
  'i-cup-01': {
    code: 'J-11',
    category: 'supply',
    name: '一次性纸杯（大号）',
    batch: 'S-108',
    qty: 1,
    unit: '条',
    location: '茶水间',
    condition: '未拆封',
    note: '规格与交出方略有出入',
  },
}

/** 18:20 修订：钥匙备注被改，访客登记表漏登先撤下，其余行号重排。 */
const OUTGOING_V2: SeedMap = {
  ...OUTGOING_V1,
  'o-key-01': { ...OUTGOING_V1['o-key-01'], code: 'J-03', note: '已与配电房王工电话确认' },
  'o-radio-01': { ...OUTGOING_V1['o-radio-01'], code: 'J-02' },
  'o-visitor-01': undefined as never,
  'o-night-01': { ...OUTGOING_V1['o-night-01'], code: 'J-05' },
  'o-park-01': { ...OUTGOING_V1['o-park-01'], code: 'J-06' },
  'o-cup-01': { ...OUTGOING_V1['o-cup-01'], code: 'J-07' },
  'o-lost-01': {
    code: 'J-08',
    category: 'task',
    name: '遗失物登记簿',
    batch: 'T-1202',
    qty: 1,
    unit: '本',
    location: '前台失物柜',
    condition: '在填',
    note: '新增一本登记簿',
  },
}

/** 18:40 终版：补回访客登记表；对讲机备注补充耳麦。 */
const OUTGOING_V3: SeedMap = {
  ...OUTGOING_V2,
  'o-radio-01': { ...OUTGOING_V2['o-radio-01'], note: '电池已充满，另配耳麦一副' },
  'o-visitor-01': { ...OUTGOING_V1['o-visitor-01'], code: 'J-09', note: '11 月一本已归档，补齐 12 月' },
}

/** 19:10 复核版：在中控台又找回一台对讲机，实为 3 台；其余不动。 */
const OUTGOING_V4: SeedMap = {
  ...OUTGOING_V3,
  'o-radio-01': {
    ...OUTGOING_V3['o-radio-01'],
    qty: 3,
    note: '电池已充满，另配耳麦一副；复核又找回 1 台',
  },
}

/** 18:25 修订：A4 纸复核为 2 包；对讲机 B 暂未找到先撤下，其余行号重排。 */
const INCOMING_V2: SeedMap = {
  ...INCOMING_V1,
  'i-card-a-01': { ...INCOMING_V1['i-card-a-01'], code: 'J-01' },
  'i-card-b-01': { ...INCOMING_V1['i-card-b-01'], code: 'J-02' },
  'i-radio-a-01': { ...INCOMING_V1['i-radio-a-01'], code: 'J-03' },
  'i-radio-b-01': undefined as never,
  'i-key-01': { ...INCOMING_V1['i-key-01'], code: 'J-04' },
  'i-paper-a-01': { ...INCOMING_V1['i-paper-a-01'], code: 'J-05', qty: 2, note: '复核后实际 2 包' },
  'i-paper-b-01': { ...INCOMING_V1['i-paper-b-01'], code: 'J-06' },
  'i-visitor-01': { ...INCOMING_V1['i-visitor-01'], code: 'J-07' },
  'i-night-01': { ...INCOMING_V1['i-night-01'], code: 'J-08' },
  'i-lost-01': { ...INCOMING_V1['i-lost-01'], code: 'J-09' },
  'i-cup-01': { ...INCOMING_V1['i-cup-01'], code: 'J-10' },
}

/** 18:45 终版：A4 纸复核回到 3 包，补交接备注一条（对讲机 B 仍未找回）。 */
const INCOMING_V3: SeedMap = {
  ...INCOMING_V2,
  'i-paper-a-01': { ...INCOMING_V1['i-paper-a-01'], code: 'J-05', note: '已按领用单点过，复核回到 3 包' },
  'i-paper-b-01': { ...INCOMING_V1['i-paper-b-01'], code: 'J-06' },
  'i-handover-note-01': {
    code: 'J-12',
    category: 'task',
    name: '交接备注',
    batch: 'N-1201',
    qty: 1,
    unit: '条',
    location: '值班台',
    condition: '已签',
    note: '接收方补充：夜班需留意供暖阀',
  },
}

/** 去掉值为 undefined 的键（用于「本条已撤下」）。 */
function prune(seed: SeedMap): SeedMap {
  return Object.fromEntries(Object.entries(seed).filter(([, value]) => value !== undefined))
}

function build(seed: SeedMap): HandoverRecord[] {
  return records(prune(seed))
}

export const OUTGOING_VERSIONS: ListVersion[] = [
  {
    id: 'out-v1',
    side: 'outgoing',
    label: '交出清单 · 18:00 初稿',
    shortLabel: '18:00 初稿',
    revisedAt: '2026-12-01T18:00:00',
    operator: '晚班 · 李师傅',
    summary: '晚班收尾时逐项登记，共 8 项',
    records: build(OUTGOING_V1),
  },
  {
    id: 'out-v2',
    side: 'outgoing',
    label: '交出清单 · 18:20 修订',
    shortLabel: '18:20 修订',
    revisedAt: '2026-12-01T18:20:00',
    operator: '晚班 · 李师傅',
    summary: '钥匙备注改写；访客登记表漏登先撤下；行号重排',
    records: build(OUTGOING_V2),
  },
  {
    id: 'out-v3',
    side: 'outgoing',
    label: '交出清单 · 18:40 终版',
    shortLabel: '18:40 终版',
    revisedAt: '2026-12-01T18:40:00',
    operator: '晚班 · 李师傅',
    summary: '补回访客登记表；对讲机备注补充耳麦',
    records: build(OUTGOING_V3),
  },
  {
    id: 'out-v4',
    side: 'outgoing',
    label: '交出清单 · 19:10 复核版',
    shortLabel: '19:10 复核',
    revisedAt: '2026-12-01T19:10:00',
    operator: '晚班 · 李师傅',
    summary: '复核时又找回 1 台对讲机，交出数量改为 3；行号不变',
    records: build(OUTGOING_V4),
  },
]

export const INCOMING_VERSIONS: ListVersion[] = [
  {
    id: 'in-v1',
    side: 'incoming',
    label: '接收清单 · 18:05 初稿',
    shortLabel: '18:05 初稿',
    revisedAt: '2026-12-01T18:05:00',
    operator: '夜班 · 小陈',
    summary: '接班清点登记，共 11 项（含单方新增 1 项）',
    records: build(INCOMING_V1),
  },
  {
    id: 'in-v2',
    side: 'incoming',
    label: '接收清单 · 18:25 修订',
    shortLabel: '18:25 修订',
    revisedAt: '2026-12-01T18:25:00',
    operator: '夜班 · 小陈',
    summary: 'A4 纸复核为 2 包；对讲机 B 暂未找到先撤下；行号重排',
    records: build(INCOMING_V2),
  },
  {
    id: 'in-v3',
    side: 'incoming',
    label: '接收清单 · 18:45 终版',
    shortLabel: '18:45 终版',
    revisedAt: '2026-12-01T18:45:00',
    operator: '夜班 · 小陈',
    summary: 'A4 纸回到 3 包；补交接备注一条',
    records: build(INCOMING_V3),
  },
]

export const DEFAULT_VERSION_IDS = { outgoing: 'out-v1', incoming: 'in-v1' } as const

/** 「同名不同批次」「部分匹配」等示例说明，界面与测试共用。 */
export const SAMPLE_HINTS = [
  {
    title: '拆条合并 · 数量计算',
    body: '接收方 J-04 / J-05 两台对讲机合回交出方 J-03 一条，合计 2 台，与交出数量一致。',
  },
  {
    title: '同名不同批次 · 需人工确认',
    body: '临时门禁卡在接收方拆成 J-01（2026-11-A）与 J-02（2026-11-B），合并前须逐项核对批次。',
  },
  {
    title: '部分匹配',
    body: '交出「配电间钥匙」与接收「配电间钥匙（备用）」名称仅部分相符，需确认后才可合并。',
  },
  {
    title: '未覆盖差额',
    body: 'A4 复印纸交出 5 包，接收 3 + 1 包，合并后仍缺 1 包，留在待处理区。',
  },
  {
    title: '载入新版本',
    body: '把任一清单切到下一版：来源被改的组显示「过期待重审」，被撤下的来源需撤销重做。',
  },
] as const
