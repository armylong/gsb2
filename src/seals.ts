/**
 * 章名（印章种类）定义。
 * 组件只依赖这里的数据，练习页可以随意增删章名。
 */

export type SealShape = 'round' | 'square'

export interface SealDef {
  id: string
  /** 选择列表 / 按钮上显示的章名 */
  name: string
  /** 盖在纸上的印面文字（1~2 个字） */
  face: string
  /** 印泥颜色 */
  color: string
  /** 印面形状 */
  shape: SealShape
  /** 一句话说明，用于教学页 */
  hint: string
}

export const DEFAULT_SEAL_ID = 'yang'

export const SEALS: SealDef[] = [
  {
    id: 'yang',
    name: '样章',
    face: '样',
    color: '#c0392b',
    shape: 'square',
    hint: '教学默认样章，单击按钮盖的就是它',
  },
  {
    id: 'yue',
    name: '已阅',
    face: '已阅',
    color: '#b03a2e',
    shape: 'round',
    hint: '批阅类印章',
  },
  {
    id: 'tongguo',
    name: '通过',
    face: '通过',
    color: '#1e8449',
    shape: 'round',
    hint: '审核通过',
  },
  {
    id: 'dinggao',
    name: '定稿',
    face: '定稿',
    color: '#922b21',
    shape: 'square',
    hint: '最终定稿用印',
  },
  {
    id: 'fuhe',
    name: '复核',
    face: '核',
    color: '#1f618d',
    shape: 'round',
    hint: '复核确认',
  },
  {
    id: 'zuofei',
    name: '作废',
    face: '废',
    color: '#5d6d7e',
    shape: 'square',
    hint: '作废标记，灰色印泥',
  },
]

export function getSeal(id: string | undefined | null): SealDef {
  return SEALS.find((s) => s.id === id) ?? SEALS[0]
}
