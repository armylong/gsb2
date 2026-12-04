// 曝光引擎：全部为纯函数 + 静态数据，UI 状态之外没有任何随机来源。
// 统一以“档 (stop)”为坐标：每相差 1 个 EV，对应一倍光量。

export type DialType = 'shutter' | 'aperture' | 'iso'
export type TableId = 'fullThirds' | 'sparseStops'

export interface MasterEntry {
  /** 主网格下标：同一 id 在任意档位表里都指向同一个物理档位 */
  idx: number
  /** 物理量标签，如 1/125、f/2.8、400 */
  label: string
  /** 相对基准点的档数（按主网格 1/3 档计），整数 = 整档 */
  stops: number
}

export interface DialEntry extends MasterEntry {
  id: string
  /** 该档与上一档相差多少档（首档为 0） */
  stepFromPrev: number
  /** 是否为整档（false 表示 1/3 中间档） */
  isFullStop: boolean
}

export interface DialTableDef {
  id: TableId
  name: string
  description: string
  dials: Record<DialType, DialEntry[]>
}

export interface Combo {
  shutter: string
  aperture: string
  iso: string
}

export interface Suggestion {
  combo: Combo
  /** 与目标曝光的差（档），0 即等量曝光 */
  residual: number
  /** 相对当前组合，每个拨盘移动了多少档（正 = 加光方向） */
  moves: Record<DialType, number>
  atBoundary: DialType[]
}

export interface TableSwitchMapping {
  from: TableId
  to: TableId
  /** 每个拨盘：旧值在新表里不存在时，给出就近的两个候选 */
  mappings: Record<
    DialType,
    {
      oldId: string
      oldLabel: string
      exact: boolean
      candidates: { id: string; label: string; diffStops: number }[]
    }
  >
}

// ---------------------------------------------------------------------------
// 主网格：标准 1/3 档序列，物理量标签按摄影惯例取整显示
// ---------------------------------------------------------------------------

const SHUTTER_LABELS = [
  '4″', '3.2″', '2.5″', '2″', '1.6″', '1.3″', '1″', '0.8″', '0.6″', '0.5″',
  '0.4″', '0.3″', '1/4', '1/5', '1/6', '1/8', '1/10', '1/13', '1/15', '1/20',
  '1/25', '1/30', '1/40', '1/50', '1/60', '1/80', '1/100', '1/125', '1/160',
  '1/200', '1/250', '1/320', '1/400', '1/500', '1/640', '1/800', '1/1000',
  '1/1300', '1/1600', '1/2000', '1/2500', '1/3200', '1/4000',
]

const APERTURE_LABELS = [
  'f/1', 'f/1.1', 'f/1.2', 'f/1.4', 'f/1.6', 'f/1.8', 'f/2', 'f/2.2', 'f/2.5',
  'f/2.8', 'f/3.2', 'f/3.5', 'f/4', 'f/4.5', 'f/5', 'f/5.6', 'f/6.3', 'f/7.1',
  'f/8', 'f/9', 'f/10', 'f/11', 'f/13', 'f/14', 'f/16', 'f/18', 'f/20', 'f/22',
]

const ISO_LABELS = [
  '100', '125', '160', '200', '250', '320', '400', '500', '640', '800', '1000',
  '1250', '1600', '2000', '2500', '3200', '4000', '5000', '6400', '8000', '10000',
  '12800',
]

function buildMaster(type: DialType, labels: string[]): MasterEntry[] {
  return labels.map((label, idx) => {
    let stops: number
    if (type === 'shutter') {
      // 1″ 为基准 (idx 6, stops 0)：越慢（idx 小）档数越大（进光越多）
      stops = (6 - idx) / 3
    } else {
      // f/1 与 ISO 100 为各自基准 (idx 0, stops 0)
      stops = idx / 3
    }
    return { idx, label, stops }
  })
}

export const MASTER: Record<DialType, MasterEntry[]> = {
  shutter: buildMaster('shutter', SHUTTER_LABELS),
  aperture: buildMaster('aperture', APERTURE_LABELS),
  iso: buildMaster('iso', ISO_LABELS),
}

export function masterByIdx(type: DialType, idx: number): MasterEntry {
  return MASTER[type][idx]
}

export function entryId(type: DialType, idx: number): string {
  return `${type}:${idx}`
}

// ---------------------------------------------------------------------------
// 两套档位表
// ---------------------------------------------------------------------------

/** 保留主网格中的哪些下标；true = 该 1/3 档可选 */
type KeepRule = (idx: number) => boolean

const keepAll: KeepRule = () => true
// 稀疏表：快门与感光度只剩整档（idx 为 3 的倍数），光圈保留全部 1/3 档
const keepFullStops: KeepRule = (idx) => idx % 3 === 0

function buildDial(type: DialType, keep: KeepRule): DialEntry[] {
  const out: DialEntry[] = []
  for (const m of MASTER[type]) {
    if (!keep(m.idx)) continue
    const prev = out[out.length - 1]
    out.push({
      ...m,
      id: entryId(type, m.idx),
      // 步长只表示“每档改变多少”，用绝对值；方向由拨盘顺序在 UI 表达
      stepFromPrev: prev ? Math.abs(m.stops - prev.stops) : 0,
      isFullStop: m.idx % 3 === 0,
    })
  }
  return out
}

function buildTable(
  id: TableId,
  name: string,
  description: string,
  rules: Record<DialType, KeepRule>,
): DialTableDef {
  return {
    id,
    name,
    description,
    dials: {
      shutter: buildDial('shutter', rules.shutter),
      aperture: buildDial('aperture', rules.aperture),
      iso: buildDial('iso', rules.iso),
    },
  }
}

export const TABLES: Record<TableId, DialTableDef> = {
  fullThirds: buildTable(
    'fullThirds',
    '完整 1/3 档表',
    '快门、光圈、感光度都有全部 1/3 中间档。',
    { shutter: keepAll, aperture: keepAll, iso: keepAll },
  ),
  sparseStops: buildTable(
    'sparseStops',
    '缺档表（整档机身）',
    '快门与感光度只有整档，中间 1/3 档缺失；光圈仍有 1/3 档。',
    { shutter: keepFullStops, aperture: keepAll, iso: keepFullStops },
  ),
}

export const DIAL_META: Record<DialType, { name: string; unit: string; lightHint: string }> = {
  shutter: { name: '快门速度', unit: '', lightHint: '放慢快门 → 进光增加' },
  aperture: { name: '光圈', unit: '', lightHint: '开大光圈（f 值变小）→ 进光增加' },
  iso: { name: '感光度 ISO', unit: '', lightHint: '提高 ISO → 感光增强' },
}

// ---------------------------------------------------------------------------
// 查找与 EV 贡献
// ---------------------------------------------------------------------------

const entryCache = new Map<string, MasterEntry>()
function lookup(type: DialType, id: string): MasterEntry {
  const cached = entryCache.get(id)
  if (cached) return cached
  const idx = Number(id.split(':')[1])
  const e = MASTER[type][idx]
  if (!e) throw new Error(`未知档位 id: ${id}`)
  entryCache.set(id, e)
  return e
}

/** 单个拨盘对“总曝光坐标 L”的贡献（档）。三项相加即可比较曝光。 */
export function evContribution(type: DialType, id: string): number {
  const e = lookup(type, id)
  switch (type) {
    case 'shutter':
      return e.stops // 放慢一档 +1
    case 'aperture':
      return -e.stops // 收一档（idx 增大）-1
    case 'iso':
      return e.stops // ISO 提高一档 +1
  }
}

export function comboExposure(combo: Combo): number {
  return (
    evContribution('shutter', combo.shutter) +
    evContribution('aperture', combo.aperture) +
    evContribution('iso', combo.iso)
  )
}

export function labelOf(type: DialType, id: string): string {
  return lookup(type, id).label
}

export function findEntry(table: DialTableDef, type: DialType, id: string): DialEntry | undefined {
  return table.dials[type].find((d) => d.id === id)
}

// ---------------------------------------------------------------------------
// 格式
// ---------------------------------------------------------------------------

export function formatStops(v: number): string {
  const r = Math.round(v * 3) / 3
  if (Math.abs(r) < 1e-9) return '0 档'
  const sign = r > 0 ? '+' : '−'
  const abs = Math.abs(r)
  const whole = Math.floor(abs + 1e-9)
  const frac = Math.round((abs - whole) * 3)
  let text: string
  if (frac === 0) text = `${whole}`
  else if (whole === 0) text = frac === 1 ? '1/3' : '2/3'
  else text = `${whole} ${frac === 1 ? '1/3' : '2/3'}`
  return `${sign}${text} 档`
}

// ---------------------------------------------------------------------------
// 换表映射：旧值缺失时就近确认
// ---------------------------------------------------------------------------

export function nearestEntries(
  table: DialTableDef,
  type: DialType,
  oldId: string,
): { id: string; label: string; diffStops: number }[] {
  const oldIdx = Number(oldId.split(':')[1])
  const dial = table.dials[type]
  // 二分找到第一个 idx >= oldIdx 的位置，取其与前一个 —— 物理网格两侧最近的可选档
  let lo = 0
  let hi = dial.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (dial[mid].idx < oldIdx) lo = mid + 1
    else hi = mid
  }
  const upper = dial[lo]
  const lower = dial[lo - 1]
  const picked = [lower, upper].filter((e): e is DialEntry => !!e)
  return picked.map((e) => ({
    id: e.id,
    label: e.label,
    diffStops: roundThird(e.stops - MASTER[type][oldIdx].stops),
  }))
}

export function buildSwitchMapping(
  from: DialTableDef,
  to: DialTableDef,
  combo: Combo,
): TableSwitchMapping {
  const types: DialType[] = ['shutter', 'aperture', 'iso']
  const mappings = {} as TableSwitchMapping['mappings']
  for (const type of types) {
    const oldId = combo[type]
    const oldLabel = lookup(type, oldId).label
    const exact = findEntry(to, type, oldId) !== undefined
    mappings[type] = {
      oldId,
      oldLabel,
      exact,
      candidates: exact
        ? [{ id: oldId, label: oldLabel, diffStops: 0 }]
        : nearestEntries(to, type, oldId),
    }
  }
  return { from: from.id, to: to.id, mappings }
}

// ---------------------------------------------------------------------------
// 锁定与就近真实组合
// ---------------------------------------------------------------------------

export interface SuggestOptions {
  table: DialTableDef
  /** 调整后的当前组合（被锁住的拨盘固定在此） */
  current: Combo
  /** 调整前的目标曝光（档坐标）。建议就是朝它补齐。 */
  targetExposure: number
  locked: Record<DialType, boolean>
  /** 最多返回几条 */
  limit?: number
}

export function suggestCombos(options: SuggestOptions): Suggestion[] {
  const { table, current, targetExposure, locked } = options
  const limit = options.limit ?? 4
  const types: DialType[] = ['shutter', 'aperture', 'iso']

  const lockedContribution = types
    .filter((t) => locked[t])
    .reduce((sum, t) => sum + evContribution(t, current[t]), 0)

  const free = types.filter((t) => !locked[t])
  const pools = free.map((t) => table.dials[t])
  const lockedAtBoundary: DialType[] = types.filter(
    (t) =>
      locked[t] &&
      (current[t] === table.dials[t][0].id ||
        current[t] === table.dials[t][table.dials[t].length - 1].id),
  )

  const results: Suggestion[] = []
  const indices = free.map(() => 0)

  const enumerate = (k: number) => {
    if (k === free.length) {
      const candidate: Combo = { ...current }
      let freeContribution = 0
      for (let j = 0; j < free.length; j++) {
        const t = free[j]
        const entry = pools[j][indices[j]]
        candidate[t] = entry.id
        freeContribution += evContribution(t, entry.id)
      }
      const residual = targetExposure - (lockedContribution + freeContribution)
      const moves = {} as Record<DialType, number>
      const atBoundary: DialType[] = [...lockedAtBoundary]
      for (const t of types) {
        moves[t] = evContribution(t, candidate[t]) - evContribution(t, current[t])
        if (
          !locked[t] &&
          (candidate[t] === table.dials[t][0].id ||
            candidate[t] === table.dials[t][table.dials[t].length - 1].id)
        ) {
          atBoundary.push(t)
        }
      }
      results.push({ combo: candidate, residual, moves, atBoundary })
      return
    }
    for (let i = 0; i < pools[k].length; i++) {
      indices[k] = i
      enumerate(k + 1)
    }
  }
  enumerate(0)

  // 先按真实曝光偏差（不取整），再按拨盘移动幅度排序；等量 (residual=0) 必在最前
  const moveCost = (s: Suggestion) =>
    Math.abs(s.moves.shutter) + Math.abs(s.moves.aperture) + Math.abs(s.moves.iso)
  results.sort((a, b) => {
    const ra = Math.abs(a.residual)
    const rb = Math.abs(b.residual)
    if (Math.abs(ra - rb) > 1e-9) return ra - rb
    return moveCost(a) - moveCost(b)
  })

  // 去重（同样的组合只留一条）
  const seen = new Set<string>()
  const unique: Suggestion[] = []
  for (const s of results) {
    const key = `${s.combo.shutter}|${s.combo.aperture}|${s.combo.iso}`
    if (seen.has(key)) continue
    seen.add(key)
    unique.push({ ...s, residual: roundThird(s.residual) })
    if (unique.length >= limit) break
  }
  return unique
}

function roundThird(v: number): number {
  return Math.round(v * 3) / 3
}

/** 全部自由拨盘都顶到边界仍达不到目标时，返回剩余档数与触边的拨盘。 */
export function boundaryResidual(
  table: DialTableDef,
  current: Combo,
  locked: Record<DialType, boolean>,
  targetExposure: number,
): { residual: number; boundaries: DialType[] } | null {
  const types: DialType[] = ['shutter', 'aperture', 'iso']
  const trial: Combo = { ...current }
  const boundaries: DialType[] = []
  for (const t of types) {
    if (locked[t]) continue
    const dial = table.dials[t]
    // 直接在“原地 / 首端点 / 末端点”三者里挑最接近目标的，规避方向歧义
    const restEv = comboExposure(trial) - evContribution(t, trial[t])
    const options = [trial[t], dial[0].id, dial[dial.length - 1].id]
    let bestId = trial[t]
    let bestGap = Infinity
    for (const id of options) {
      const gap = Math.abs(targetExposure - (restEv + evContribution(t, id)))
      // 严格更优则替换；并列时端点优先于原地（让触边事实可见）
      if (gap < bestGap - 1e-12) {
        bestGap = gap
        bestId = id
      } else if (Math.abs(gap - bestGap) <= 1e-12 && id !== trial[t] && bestId === trial[t]) {
        bestId = id
      }
    }
    if (bestId !== trial[t]) {
      trial[t] = bestId
      boundaries.push(t)
    }
  }
  const residual = roundThird(targetExposure - comboExposure(trial))
  if (Math.abs(residual) < 1e-9) return null
  return { residual, boundaries }
}

// ---------------------------------------------------------------------------
// 内置课堂样例：全部为整档物理档位，两张表都能复现，且曝光坐标相同
// ---------------------------------------------------------------------------

export interface SampleDef {
  id: string
  title: string
  story: string
  combo: Combo
}

const S = (idx: number) => entryId('shutter', idx)
const A = (idx: number) => entryId('aperture', idx)
const I = (idx: number) => entryId('iso', idx)

export const SAMPLES: SampleDef[] = [
  {
    id: 'general',
    title: '通用手持（基准）',
    story: '1/60 · f/5.6 · ISO 100：日常快照的稳妥起点，快门能稳住手持，景深适中。',
    combo: { shutter: S(24), aperture: A(15), iso: I(0) },
  },
  {
    id: 'motion',
    title: '运动快门优先',
    story: '快门提到 1/1000 凝固运动，光圈开大到 f/1.4 补回同样的光，景深明显变浅。',
    combo: { shutter: S(36), aperture: A(3), iso: I(0) },
  },
  {
    id: 'dof',
    title: '浅景深优先',
    story: '光圈开大到 f/2.8 虚化背景，用 1/250 维持同样曝光；主体突出、前后景化开。',
    combo: { shutter: S(30), aperture: A(9), iso: I(0) },
  },
  {
    id: 'lowlight',
    title: '弱光高 ISO',
    story: '光线不够：快门放慢到 1/30、光圈 f/22 保证全景深，ISO 提到 800 把曝光补齐，噪点增加。',
    combo: { shutter: S(21), aperture: A(27), iso: I(9) },
  },
  {
    id: 'flow',
    title: '流水长曝',
    story: '快门放到 1/4 让水流拉丝，光圈收到 f/22 抵消多出的光，全景深，ISO 保持 100。',
    combo: { shutter: S(12), aperture: A(27), iso: I(0) },
  },
]

// 校验样例：等量曝光（L 相同），且物理档位在两张表中都存在
export function assertSamplesValid(): void {
  const expected = comboExposure(SAMPLES[0].combo)
  for (const s of SAMPLES) {
    const got = comboExposure(s.combo)
    if (Math.abs(got - expected) > 1e-9) {
      throw new Error(`样例 ${s.id} 曝光不一致: ${got} ≠ ${expected}`)
    }
    for (const t of ['shutter', 'aperture', 'iso'] as DialType[]) {
      for (const table of Object.values(TABLES)) {
        if (!findEntry(table, t, s.combo[t])) {
          throw new Error(`样例 ${s.id} 的 ${t} 在表 ${table.id} 中不存在`)
        }
      }
    }
  }
}

// ---------------------------------------------------------------------------
// 场景示意所需的纯计算（运动模糊 / 景深 / 噪点 / 高光裁切）
// ---------------------------------------------------------------------------

export interface SceneMetrics {
  /** 运动模糊量 0..1（快门越慢越大） */
  motionBlur: number
  /** 前景虚化 0..1、背景虚化 0..1（光圈越大越虚） */
  foregroundBlur: number
  backgroundBlur: number
  /** 噪点强度 0..1（ISO 越高越强） */
  noise: number
  /** 高光裁切强度 0..1（相对样例基准曝光过曝多少） */
  clipping: number
  /** 相对基准曝光的差（档），正 = 过曝 */
  exposureDelta: number
  /** 场景整体亮度系数 0.55..1.15 */
  brightness: number
}

export function sceneMetrics(combo: Combo, baselineExposure: number): SceneMetrics {
  const s = lookup('shutter', combo.shutter)
  const a = lookup('aperture', combo.aperture)
  const i = lookup('iso', combo.iso)
  const exposure = comboExposure(combo)
  const exposureDelta = roundThird(exposure - baselineExposure)

  // 快门：主网格 4″(idx0) 到 1/4000(idx42)，映射到 0..1
  const motionBlur = clamp(1 - s.idx / 42, 0, 1)
  // 光圈：f/1(idx0) 全开最虚 → f/22(idx27) 最清晰
  const blur = clamp(1 - a.idx / 27, 0, 1)
  const foregroundBlur = clamp(blur * 0.85, 0, 1)
  const backgroundBlur = clamp(0.25 + blur * 0.75, 0, 1)
  // ISO：100(idx0) → 12800(idx21)
  const noise = clamp(i.idx / 21, 0, 1)
  // 高光：基准之上 +2 档开始裁切，+4 档全裁
  const clipping = clamp((exposureDelta - 2) / 2, 0, 1)
  const brightness = clamp(1 + exposureDelta * 0.06, 0.55, 1.15)

  return {
    motionBlur,
    foregroundBlur,
    backgroundBlur,
    noise,
    clipping,
    exposureDelta,
    brightness,
  }
}

function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v))
}

/** 确定性伪随机：同样组合永远生成同样噪点（无 Math.random）。 */
export function deterministicNoiseDots(seedKey: string, count: number) {
  let seed = 2166136261
  for (let k = 0; k < seedKey.length; k++) {
    seed ^= seedKey.charCodeAt(k)
    seed = Math.imul(seed, 16777619)
  }
  const next = () => {
    seed ^= seed << 13
    seed ^= seed >>> 17
    seed ^= seed << 5
    seed >>>= 0
    return seed / 4294967296
  }
  return Array.from({ length: count }, () => ({
    x: next() * 360,
    y: next() * 240,
    r: 0.4 + next() * 1.1,
    o: 0.15 + next() * 0.45,
  }))
}
