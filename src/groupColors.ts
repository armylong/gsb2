import { store } from './store'

const palette = [
  '#2563eb', '#dc2626', '#16a34a', '#d97706', '#7c3aed',
  '#0891b2', '#db2777', '#65a30d', '#9333ea', '#0d9488',
]

/** 未归群记录用灰色；已归群按群序号取色，保证各视图颜色一致 */
export function recordColor(recordId: string): string {
  const idx = store.groups.findIndex((g) => g.recordIds.includes(recordId))
  return idx >= 0 ? palette[idx % palette.length] : '#9ca3af'
}

export function groupColor(groupId: string): string {
  const idx = store.groups.findIndex((g) => g.id === groupId)
  return idx >= 0 ? palette[idx % palette.length] : '#9ca3af'
}
