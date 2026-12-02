import type { Dataset } from './types'

/**
 * 样例钻孔（0–10 m）。刻意覆盖：
 * - R1 位置已知的缺段；R2 钻进 2 m 只取回 1 m 多，且缺段位置未知
 * - R4/R5 在 7.0–7.3 m 补取，原取芯与补取芯严格重叠
 * - 箱 2 从右往左装；S8/S9 让一次查询可以跨箱
 */
export function buildSampleDataset(): Dataset {
  const runs = [
    {
      id: 'R1',
      name: '回次 1',
      from: 0,
      to: 2,
      unknownLoss: false,
      gaps: [{ id: 'G1', from: 0.62, to: 0.86, note: '破碎流失（位置已丈量）' }],
      note: '顶部覆盖层',
    },
    {
      id: 'R2',
      name: '回次 2',
      from: 2,
      to: 4,
      unknownLoss: true,
      gaps: [],
      note: '钻进 2.00 m，实取约 1.18 m，缺失位置未丈量',
    },
    {
      id: 'R3',
      name: '回次 3',
      from: 4,
      to: 6,
      unknownLoss: false,
      gaps: [],
    },
    {
      id: 'R4',
      name: '回次 4（原取芯）',
      from: 6,
      to: 8,
      unknownLoss: false,
      gaps: [{ id: 'G2', from: 7.0, to: 7.3, note: '原取芯在该段采取率不足' }],
      note: '后由回次 5 补取 7.0–7.3 m',
    },
    {
      id: 'R5',
      name: '回次 5（补取）',
      from: 7,
      to: 7.3,
      unknownLoss: false,
      gaps: [],
      note: '针对 R4 缺失段的补取芯',
    },
    {
      id: 'R6',
      name: '回次 6',
      from: 8,
      to: 10,
      unknownLoss: false,
      gaps: [],
    },
  ]

  const boxes = [
    { id: 'B1', name: '箱 1', capacity: 5, direction: 'ltr' as const },
    { id: 'B2', name: '箱 2', capacity: 5, direction: 'rtl' as const },
    { id: 'B3', name: '箱 3', capacity: 5, direction: 'ltr' as const },
  ]

  const segments = [
    // 箱 1：从左往右
    { id: 'S1', runId: 'R1', from: 0.0, to: 0.62, isReplacement: false, boxId: 'B1', cellIndex: 1 },
    { id: 'S2', runId: 'R1', from: 0.86, to: 2.0, isReplacement: false, boxId: 'B1', cellIndex: 2 },
    { id: 'S3', runId: 'R2', from: 2.0, to: 3.2, isReplacement: false, boxId: 'B1', cellIndex: 3, note: '本回次另有缺失，位置未知' },
    { id: 'S4', runId: 'R3', from: 4.0, to: 5.1, isReplacement: false, boxId: 'B1', cellIndex: 4 },
    { id: 'S5', runId: 'R3', from: 5.1, to: 6.0, isReplacement: false, boxId: 'B1', cellIndex: 5 },
    // 箱 2：从右往左装（视觉上 S6 在最右）
    { id: 'S6', runId: 'R4', from: 6.0, to: 7.0, isReplacement: false, boxId: 'B2', cellIndex: 1 },
    { id: 'S7', runId: 'R4', from: 7.3, to: 8.0, isReplacement: false, boxId: 'B2', cellIndex: 2 },
    // 箱 3
    { id: 'S8', runId: 'R5', from: 7.0, to: 7.3, isReplacement: true, boxId: 'B3', cellIndex: 1, note: '补取芯' },
    { id: 'S9', runId: 'R6', from: 8.0, to: 9.0, isReplacement: false, boxId: 'B3', cellIndex: 2 },
    { id: 'S10', runId: 'R6', from: 9.0, to: 9.6, isReplacement: false, boxId: 'B3', cellIndex: 3 },
    { id: 'S11', runId: 'R6', from: 9.6, to: 10.0, isReplacement: false, boxId: 'B3', cellIndex: 4 },
  ]

  return { runs, segments, boxes }
}
