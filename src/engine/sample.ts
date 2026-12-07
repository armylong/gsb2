export interface SampleEntry {
  key: string
  raw: string
  note?: string
}

/** 完全虚构的文具价目与数量样例；公式只使用数字、加减乘除和 SUM */
export const SAMPLE_ENTRIES: SampleEntry[] = [
  { key: 'A1', raw: '品名' },
  { key: 'B1', raw: '单价(元)' },
  { key: 'C1', raw: '数量' },
  { key: 'D1', raw: '小计' },
  { key: 'E1', raw: '折后(元)' },
  { key: 'A2', raw: '铅笔' },
  { key: 'B2', raw: '2.5' },
  { key: 'C2', raw: '12' },
  { key: 'D2', raw: '=B2*C2' },
  { key: 'E2', raw: '=D2*$B$8' },
  { key: 'A3', raw: '橡皮' },
  { key: 'B3', raw: '1.2' },
  { key: 'C3', raw: '30' },
  { key: 'A4', raw: '笔记本' },
  { key: 'B4', raw: '6.8' },
  { key: 'C4', raw: '8' },
  { key: 'A5', raw: '直尺' },
  { key: 'B5', raw: '3.5' },
  { key: 'C5', raw: '15' },
  { key: 'A6', raw: '书签' },
  { key: 'B6', raw: '0.8' },
  { key: 'C6', raw: '40' },
  { key: 'A7', raw: '货物合计' },
  { key: 'D7', raw: '=SUM(D2:D6)' },
  { key: 'E7', raw: '=SUM(E2:E6)' },
  { key: 'A8', raw: '折扣率' },
  { key: 'B8', raw: '0.85' },
  { key: 'A9', raw: '运费' },
  { key: 'B9', raw: '12' },
  { key: 'A10', raw: '应付' },
  { key: 'D10', raw: '=D7*$B$8+$B$9' },
  { key: 'A12', raw: '注：本页所有品名与价格均为虚构' },
]

export const SAMPLE_HINT =
  '样例：虚构文具价目。D2 已写好「=B2*C2」，E2 已写好「=D2*$B$8」；把 D2:E2 向右拖之前，先在预览里看 E2 里 $B$8 为什么不动。'
