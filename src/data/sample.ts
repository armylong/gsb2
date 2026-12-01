import type { Segment, SiteConfig, StationEvent } from '../types'
import type { WallParts } from '../lib/time'

/**
 * 固定假样例：两份观测日志
 *  - 甲站「松岭观测站」：海外站点（默认 America/New_York），日志以当地钟面抄录为主，
 *    少量数字记录仪条目自带偏移戳。2024 年两次换钟都落在样例窗口内。
 *  - 乙站「海门观测站」：华东站点（本地时区 Asia/Shanghai，无夏令时），
 *    但这份电报日志统一用 UTC（Z）记录。
 *
 * 样例刻意覆盖：
 *  - 跨午夜：11-02 23:55 → 11-03 00:12；03-09 23:50 → 03-10 00:05
 *  - 秋令回拨重复：两条原始记录都写着 2024-11-03 01:30（分别对应 05:30Z / 06:30Z）
 *  - 春令前拨无效：2024-03-10 02:30 在美东钟面上从未存在，等待人工补正
 *  - 一对多配对：A-N6（12:05Z）同时落在 B-N8（12:04Z）与 B-N9（12:14Z）的容差内
 */

export const SITES: Record<'A' | 'B', SiteConfig> = {
  A: {
    id: 'A',
    shortName: '甲站',
    stationName: '松岭观测站',
    logName: '甲站 · 当地钟面抄录日志',
    defaultZone: 'America/New_York',
    accent: '#2a78d6',
  },
  B: {
    id: 'B',
    shortName: '乙站',
    stationName: '海门观测站',
    logName: '乙站 · 统一时间电报日志（UTC）',
    defaultZone: 'Asia/Shanghai',
    accent: '#eb6834',
  },
}

export const SEGMENTS: Segment[] = [
  {
    id: 'mar-spring',
    title: '2024-03-10 春令前拨',
    subtitle: '美东 02:00 直接跳到 03:00 —— 02:00–03:00 这一小时钟面根本没走过',
    rangeStartMs: Date.UTC(2024, 2, 9, 20, 0, 0),
    rangeEndMs: Date.UTC(2024, 2, 10, 12, 0, 0),
    transitionDates: [
      { zone: 'America/New_York', year: 2024, month: 3, day: 10, label: '美东春令前拨（EST→EDT）' },
    ],
  },
  {
    id: 'nov-fall',
    title: '2024-11-03 秋令回拨',
    subtitle: '美东 02:00 拨回 01:00 —— 01:00–02:00 这一小时钟面走了两遍',
    rangeStartMs: Date.UTC(2024, 10, 2, 20, 0, 0),
    rangeEndMs: Date.UTC(2024, 10, 4, 2, 0, 0),
    transitionDates: [
      { zone: 'America/New_York', year: 2024, month: 11, day: 3, label: '美东秋令回拨（EDT→EST）' },
    ],
  },
]

const NAIVE_RE = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})$/
const STAMP_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?(Z|[+-]\d{2}:?\d{2})$/

function parseNaive(raw: string): WallParts {
  const m = NAIVE_RE.exec(raw.trim())
  if (!m) throw new Error(`bad naive raw: ${raw}`)
  return {
    year: Number(m[1]),
    month: Number(m[2]),
    day: Number(m[3]),
    hour: Number(m[4]),
    minute: Number(m[5]),
    second: Number(m[6]),
  }
}

/** 解析带偏移或 Z 的时间戳，得到 epoch 与自带偏移分钟 */
function parseStamped(raw: string): Pick<StationEvent, 'notation' | 'explicitUtcMs' | 'explicitOffsetMin'> {
  const utcMs = Date.parse(raw)
  const m = /([+-]\d{2}):?(\d{2})$/.exec(raw)
  let offsetMin = 0
  if (m) {
    const sign = m[1].startsWith('-') ? -1 : 1
    offsetMin = sign * (Number(m[1].slice(1)) * 60 + Number(m[2]))
  }
  return {
    notation: raw.endsWith('Z') ? 'utc-timestamp' : 'offset-timestamp',
    explicitUtcMs: utcMs,
    explicitOffsetMin: offsetMin,
  }
}

function ev(
  id: string,
  siteId: 'A' | 'B',
  segmentId: string,
  lineNo: number,
  raw: string,
  observation: string,
): StationEvent {
  const trimmed = raw.trim()
  const base = { id, siteId, segmentId, lineNo, raw, observation }
  if (NAIVE_RE.test(trimmed) && !STAMP_RE.test(trimmed)) {
    return { ...base, notation: 'naive-clock', wall: parseNaive(trimmed) }
  }
  if (STAMP_RE.test(trimmed)) {
    return { ...base, ...parseStamped(trimmed) }
  }
  throw new Error(`无法识别的原始时间写法: ${raw}`)
}

export const SAMPLE_EVENTS: StationEvent[] = [
  // ---------------- 甲站 A：钟面抄录日志（按时间/抄录顺序编号） ----------------
  ev('A-M1', 'A', 'mar-spring', 1, '2024-03-09 23:50:00', '夜间能见度观测；气压 1018 hPa，微风'),
  ev('A-M2', 'A', 'mar-spring', 2, '2024-03-10 00:05:00', '跨午夜巡天记录；云量 2/8，气温 -1°C'),
  ev('A-M3', 'A', 'mar-spring', 3, '2024-03-10T01:50:00-05:00', '数字记录仪自动戳；换钟前最后一条自动记录'),
  ev('A-M4', 'A', 'mar-spring', 4, '2024-03-10 02:30:00', '原定整点气象观测；温度 4°C，记录员签名字迹潦草'),
  ev('A-M5', 'A', 'mar-spring', 5, '2024-03-10 03:15:00', '跳钟后首次巡检；记录员备注「钟快了一小时」'),
  ev('A-M6', 'A', 'mar-spring', 6, '2024-03-10T03:40:00-04:00', '数字记录仪自动戳；湿度 61%'),

  ev('A-N1', 'A', 'nov-fall', 7, '2024-11-02 23:55:00', '夜班交接；云底高 320 m，风向西北'),
  ev('A-N2', 'A', 'nov-fall', 8, '2024-11-03 00:12:00', '午夜后第一次巡检；气压 1021 hPa'),
  ev('A-N3', 'A', 'nov-fall', 9, '2024-11-03 01:30:00', '凌晨整点抄表；气温 3°C（本页第一条 01:30）'),
  ev('A-N4', 'A', 'nov-fall', 10, '2024-11-03T01:48:00-04:00', '数字记录仪自动戳；与手抄整点相隔 18 分钟'),
  ev('A-N5', 'A', 'nov-fall', 11, '2024-11-03 01:30:00', '回拨后再次整点抄表；气温 2°C（本页第二条 01:30）'),
  ev('A-N6', 'A', 'nov-fall', 12, '2024-11-03 07:05:00', '早晨例行观测；露点 1°C，有轻雾'),
  ev('A-N7', 'A', 'nov-fall', 13, '2024-11-03 20:10:00', '夜间观测；本日抄录到此结束'),

  // ---------------- 乙站 B：统一时间电报日志（UTC） ----------------
  ev('B-M1', 'B', 'mar-spring', 1, '2024-03-10T04:50:00Z', '中心站汇总报文；能见度 14 km'),
  ev('B-M2', 'B', 'mar-spring', 2, '2024-03-10T05:06:00Z', '跨午夜批次转发；云量观测同步'),
  ev('B-M3', 'B', 'mar-spring', 3, '2024-03-10T06:50:00Z', '自动站遥测帧；气压 1018 hPa'),
  ev('B-M4', 'B', 'mar-spring', 4, '2024-03-10T07:16:00Z', '巡检报；设备状态正常'),
  ev('B-M5', 'B', 'mar-spring', 5, '2024-03-10T07:30:00Z', '整点汇总；温度 4°C（与甲站缺漏条目待对）'),
  ev('B-M6', 'B', 'mar-spring', 6, '2024-03-10T07:40:00Z', '遥测帧；湿度 61%'),

  ev('B-N1', 'B', 'nov-fall', 7, '2024-11-03T03:55:00Z', '夜班交接报文；云底高 320 m'),
  ev('B-N2', 'B', 'nov-fall', 8, '2024-11-03T04:15:00Z', '午夜巡检转发；风向西北'),
  ev('B-N3', 'B', 'nov-fall', 9, '2024-11-03T05:30:00Z', '整点观测汇总；气温 3°C'),
  ev('B-N4', 'B', 'nov-fall', 10, '2024-11-03T05:48:00Z', '自动遥测帧；记录仪时间戳核对一致'),
  ev('B-N5', 'B', 'nov-fall', 11, '2024-11-03T06:20:00Z', '邻站例行报文；无对应甲站抄录'),
  ev('B-N6', 'B', 'nov-fall', 12, '2024-11-03T06:30:00Z', '整点观测汇总；气温 2°C'),
  ev('B-N7', 'B', 'nov-fall', 13, '2024-11-03T06:40:00Z', '加密观测帧；气压微升'),
  ev('B-N8', 'B', 'nov-fall', 14, '2024-11-03T12:04:00Z', '早晨例行汇总；露点 1°C'),
  ev('B-N9', 'B', 'nov-fall', 15, '2024-11-03T12:14:00Z', '轻雾补测；能见度 3 km'),
  ev('B-N10', 'B', 'nov-fall', 16, '2024-11-03T09:00:00Z', '日间例行报文；甲站日志无相近记录'),
]

/** 无效时间 A-M4 的两个人工补正建议（绝对时刻） */
export const CORRECTION_PRESETS: Array<{ id: string; label: string; utcMs: number; hint: string }> = [
  {
    id: 'after-jump-0330',
    label: '补正为跳变后钟面 03:30',
    utcMs: Date.UTC(2024, 2, 10, 7, 30, 0),
    hint: '前拨后钟面从 02:00 直接跳到 03:00；若记录员实际看到的是跳后半小时，对应 2024-03-10T07:30:00Z，与乙站 B-M5 同刻。',
  },
  {
    id: 'before-jump-0130',
    label: '补正为跳变前钟面 01:30',
    utcMs: Date.UTC(2024, 2, 10, 6, 30, 0),
    hint: '若 02:30 是笔误、实际为换钟前的 01:30（EST），对应 2024-03-10T06:30:00Z。',
  },
]

export const STORAGE_KEY = 'clock-reconcile-v1'
