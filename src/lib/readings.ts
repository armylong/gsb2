/**
 * 虚构仪器读数：模拟一台双通道电压表（基准单位 V）。
 * 刻意包含负数、零、极小正数与一条缺失记录，
 * 用于演示哪些读数不能进入对数尺。
 */
export interface InstrumentReading {
  id: string
  /** ISO 时间戳（虚构） */
  takenAt: string
  channel: 'A' | 'B'
  /** 基准单位数值；null 表示仪器未采到样本 */
  value: number | null
  note: string
}

export const INSTRUMENT_READINGS: InstrumentReading[] = [
  { id: 'R-001', takenAt: '2026-12-08T09:00:00Z', channel: 'A', value: 1.5, note: '满量程附近的正常读数' },
  { id: 'R-002', takenAt: '2026-12-08T09:02:00Z', channel: 'A', value: 0.12, note: '常规读数' },
  { id: 'R-003', takenAt: '2026-12-08T09:04:00Z', channel: 'B', value: 0.0042, note: '毫伏级弱信号' },
  { id: 'R-004', takenAt: '2026-12-08T09:06:00Z', channel: 'B', value: 0.000025, note: '25 µV 极小正数，对数尺可见' },
  { id: 'R-005', takenAt: '2026-12-08T09:08:00Z', channel: 'B', value: 0.0000008, note: '0.8 µV，接近对数尺下限' },
  { id: 'R-006', takenAt: '2026-12-08T09:10:00Z', channel: 'B', value: 0.00000005, note: '50 nV，超出对数尺下限的极小正数' },
  { id: 'R-007', takenAt: '2026-12-08T09:12:00Z', channel: 'A', value: -0.015, note: '负偏置，线性尺可见、对数尺拒绝' },
  { id: 'R-008', takenAt: '2026-12-08T09:14:00Z', channel: 'A', value: -0.0006, note: '小幅负读数' },
  { id: 'R-009', takenAt: '2026-12-08T09:16:00Z', channel: 'A', value: 0, note: '零读数，log(0) 无定义' },
  { id: 'R-010', takenAt: '2026-12-08T09:18:00Z', channel: 'B', value: null, note: '采样缺失，无值可投影' },
  { id: 'R-011', takenAt: '2026-12-08T09:20:00Z', channel: 'A', value: 0.85, note: '常规读数' },
  { id: 'R-012', takenAt: '2026-12-08T09:22:00Z', channel: 'B', value: 0.00091, note: '亚毫伏信号' },
]

/** 该读数能否进入对数尺：严格正数且有限 */
export function isLogEligible(reading: InstrumentReading): boolean {
  return reading.value !== null && Number.isFinite(reading.value) && reading.value > 0
}

/** 不能进入对数尺时的原因说明（与 format.logRejectionReason 呼应，清单直接可用） */
export function logRejectionNote(reading: InstrumentReading): string {
  if (reading.value === null) return '采样缺失：没有可投影的数值'
  if (Number.isNaN(reading.value)) return '读数为 NaN：对数无定义'
  if (reading.value < 0) return '负数：实数域内对数不接受负数'
  if (reading.value === 0) return '零：log(0) → −∞，无法放在有限对数尺上'
  return ''
}
