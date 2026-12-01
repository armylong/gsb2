/**
 * 内置示例数据（首次打开 / 重置示例时使用）。
 *
 * 刻意覆盖题目要求的场景：
 *  1. 面光区 10–18 是「刚好填满」的一段：
 *     暖白排灯(1) + 锁定成像 L-07(2, 🔒) + LED染色甲(4) + 菲涅尔C(2) = 9 格；
 *  2. 面光区 f-lock 是表中唯一（本示例重点）的锁定组，位于填满段内部；
 *  3. 顶光区 t-wash「顶光·LED染色组」从排练版 2 通道(w=2) 换成演出版 4 通道(w=4)，
 *     同一起始号、宽度变长，逼得后面的 t-spot 顺延 22 → 24；
 *  4. 耳光区 s-key 改名 + 起始号 2 → 6（触发灯），连锁把 s-wash 5→7、s-beam 8→10；
 *  5. 背景区 b-rename 是「只改名」；追光区 z2 是「只改号码」；t-wash 是「只换型号」；
 *  6. 面光工作灯 f-work 与耳光工作回路 s-work 都占 1 号 —— 不同分区同号允许。
 */
import type { PatchVersion, Zone, FixtureSpec, LightGroup } from '../types'

export const ZONES: Zone[] = [
  { id: 'z-front', name: '面光区', order: 1, min: 1, max: 24, location: '台口上方 · 第一道面光吊杆' },
  { id: 'z-side', name: '耳光区', order: 2, min: 1, max: 16, location: '台口两侧 · 耳光架' },
  { id: 'z-top', name: '顶光区', order: 3, min: 1, max: 32, location: '舞台上空 · 顶光吊杆' },
  { id: 'z-back', name: '背景区', order: 4, min: 1, max: 24, location: '舞台后区 · 天幕与背景' },
  { id: 'z-follow', name: '追光区', order: 5, min: 1, max: 14, location: '观众厅后区 · 追光位' },
]

export const SPECS: FixtureSpec[] = [
  { id: 'dim1', name: '常规调光回路', width: 1, kind: 'dimmer' },
  { id: 'spot1', name: '常规聚光灯 · 单回路', width: 1, kind: 'spot' },
  { id: 'spot2', name: '成像聚光灯 · 双通道', width: 2, kind: 'spot' },
  { id: 'wash2', name: 'LED 染色灯 · 2 通道', width: 2, kind: 'wash' },
  { id: 'wash4', name: 'LED 染色灯 · 4 通道', width: 4, kind: 'wash' },
  { id: 'beam6', name: '电脑光束灯 · 6 通道', width: 6, kind: 'beam' },
  { id: 'moving8', name: '电脑摇头灯 · 8 通道', width: 8, kind: 'moving' },
]

type SeedGroup = [
  id: string,
  name: string,
  zoneId: string,
  start: number,
  specId: string,
  locked?: boolean,
  note?: string,
]

function g(t: SeedGroup): LightGroup {
  const [id, name, zoneId, start, specId, locked = false, note] = t
  return { id, name, zoneId, start, specId, locked, ...(note ? { note } : {}) }
}

/** 排练版基线清单（25 组） */
const REHEARSAL_GROUPS: LightGroup[] = [
  // ---------- 面光区（1–24） ----------
  g(['f-work', '面光·工作场灯', 'z-front', 1, 'dim1']),
  g(['f-rowA', '面光·排灯组A', 'z-front', 2, 'wash2']), // 2–3
  g(['f-spotB', '面光·成像组B', 'z-front', 4, 'spot2']), // 4–5
  g(['f-fill1', '面光·暖白排灯', 'z-front', 10, 'dim1']), // 10（填满段起点）
  g(['f-lock', '面光·锁定成像 L-07', 'z-front', 11, 'spot2', true, '装台定位后锁定，批量试排不可移动']), // 11–12 🔒
  g(['f-wash', '面光·LED染色甲', 'z-front', 13, 'wash4']), // 13–16
  g(['f-fresC', '面光·菲涅尔 C', 'z-front', 17, 'spot2']), // 17–18（填满段终点）
  g(['f-beam', '面光·电脑光束', 'z-front', 19, 'beam6']), // 19–24 贴满区尾
  // ---------- 耳光区（1–16） ----------
  g(['s-work', '耳光·工作回路', 'z-side', 1, 'dim1']), // 与 f-work 同号不同区
  g(['s-key', '耳光·侧聚光01', 'z-side', 2, 'spot1']), // 触发灯：演出版改名并移到 6
  g(['s-wash', '耳光·染色A', 'z-side', 5, 'wash2']), // 5–6 → 演出版 7–8
  g(['s-beam', '耳光·电脑光束', 'z-side', 8, 'beam6']), // 8–13 → 演出版 10–15
  // ---------- 顶光区（1–32） ----------
  g(['t-beamA', '顶光·光束灯 A', 'z-top', 1, 'beam6']), // 1–6
  g(['t-beamB', '顶光·光束灯 B', 'z-top', 7, 'beam6']), // 7–12
  g(['t-wash', '顶光·LED染色组', 'z-top', 20, 'wash2']), // 排练 20–21(w2) → 演出 20–23(w4)
  g(['t-spot', '顶光·聚光组', 'z-top', 22, 'spot2']), // 排练 22–23 → 演出 24–25（避让加宽）
  g(['t-dim', '顶光·逆光回路', 'z-top', 30, 'dim1']), // 30
  // ---------- 背景区（1–24） ----------
  g(['b-washA', '背景·天幕染色甲', 'z-back', 1, 'wash4']), // 1–4
  g(['b-washB', '背景·天幕染色乙', 'z-back', 5, 'wash4']), // 5–8
  g(['b-beam', '背景·轮廓光束', 'z-back', 12, 'beam6']), // 12–17
  g(['b-rename', '背景·天幕灯组03', 'z-back', 20, 'spot2']), // 20–21 → 演出版改名（只改名）
  g(['b-dim', '背景·地排回路', 'z-back', 22, 'dim1']), // 22
  // ---------- 追光区（1–14） ----------
  g(['z-lock', '追光·1号追光', 'z-follow', 1, 'spot2', true, '追光位锁定']), // 1–2 🔒
  g(['z2', '追光·2号追光', 'z-follow', 3, 'spot1']), // 排练 3 → 演出 4（只改号码）
  g(['z3', '追光·备用回路', 'z-follow', 5, 'dim1']), // 5
  g(['zM', '追光·数字追光', 'z-follow', 6, 'moving8']), // 6–13
]

/** 演出版相对排练版的改动（稳定 id 配对，改名也能找到原项） */
const SHOW_OVERRIDES: Record<string, Partial<LightGroup>> = {
  // 触发灯：改名 + 改起始号（2 → 6）
  's-key': { name: '耳光·主侧光-A', start: 6, note: '演出位重新编号：由 2 移到 6' },
  // 连锁顺延
  's-wash': { start: 7, note: '避让主侧光-A，5–6 → 7–8' },
  's-beam': { start: 10, note: '避让染色A，8–13 → 10–15' },
  // 型号变宽（2 通道 → 4 通道），起始号不变
  't-wash': { specId: 'wash4', note: '演出换 4 通道染色灯，宽度 2 → 4，原地加宽' },
  // 被加宽组挤走
  't-spot': { start: 24, note: '避让加宽的 LED 染色组，22–23 → 24–25' },
  // 只改名
  'b-rename': { name: '背景·天幕染色-蓝调组' },
  // 只改号码
  z2: { start: 4 },
}

function buildShow(): LightGroup[] {
  return REHEARSAL_GROUPS.map((grp) => {
    const over = SHOW_OVERRIDES[grp.id]
    return over ? { ...grp, ...over } : { ...grp }
  })
}

export const SEED_REHEARSAL: PatchVersion = {
  id: 'rehearsal',
  label: '排练版',
  groups: REHEARSAL_GROUPS.map((x) => ({ ...x })),
}

export const SEED_SHOW: PatchVersion = {
  id: 'show',
  label: '演出版',
  groups: buildShow(),
}

/**
 * 界面上用括号/标记点出的教学高亮段（仅展示用，不参与引擎）。
 * 10–18：刚好填满的一段；11–12：段内锁定组。
 */
export interface SeedHighlight {
  zoneId: string
  from: number
  to: number
  kind: 'filled-segment' | 'locked' | 'widened'
  /** 号码带括号上的短标签 */
  label: string
  /** 标签错层：0 常规高度，1 再抬一层（避免与相邻括号标签重叠） */
  level?: 0 | 1
  title: string
  desc: string
}

export const SEED_HIGHLIGHTS: SeedHighlight[] = [
  {
    zoneId: 'z-front',
    from: 10,
    to: 18,
    kind: 'filled-segment',
    label: '填满段 10–18',
    level: 0,
    title: '刚好填满的一段（10–18）',
    desc: '1 + 2 + 4 + 2 = 9 个号码，四段首尾相接、没有空位；其中 11–12 是锁定组 L-07。',
  },
  {
    zoneId: 'z-front',
    from: 11,
    to: 12,
    kind: 'locked',
    label: '🔒 锁定 L-07 · 11–12',
    level: 1,
    title: '锁定组 · 面光 L-07（11–12）',
    desc: '批量试排时锁定组不可移动，并作为固定障碍参与空位计算。',
  },
  {
    zoneId: 'z-top',
    from: 20,
    to: 23,
    kind: 'widened',
    label: '加宽 20–23',
    level: 0,
    title: '占号宽度变长 · 顶光 LED 染色组',
    desc: '排练版为 2 通道（20–21），演出版换 4 通道规格后占 20–23，把聚光组挤到 24–25。',
  },
]

/**
 * 「载入演示批次」预设：选出一组灯组并给出批量试排选项，
 * 用于一键看到「排得下 / 排不下（带原因）/ 已锁定」三种结果。
 *
 * 预设分两步演示：默认先跑「保持原分区 + 宽度优先」；
 * 用户也可在面板里切换「统一移到追光区」看跨区容量不足的失败。
 */
export const DEMO_BATCH_IDS: string[] = [
  'f-lock', // 锁定 → locked
  'f-wash', // 面光 w4
  'f-fresC', // 面光 w2
  'f-beam', // 面光 w6
  't-wash', // 顶光 w4（加宽后的组）
  'b-beam', // 背景 w6
  'z-lock', // 追光锁定 → locked
  'zM', // 追光 w8
]

export const STORAGE_KEY = 'stage-patch-planner:show:v1'
