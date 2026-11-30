import type { Plaque, PlaqueLookup } from '../types'
import { legacyEntries, plaques } from './sampleData'

// 模拟网络延迟: 普通件 150~350ms, 标记 slow 的件 1800ms, 用来制造快速后退的竞争窗口
function latencyFor(p: Plaque | undefined): number {
  if (p?.slow) return 1800
  return 150 + Math.random() * 200
}

export function fetchPlaque(id: string): Promise<PlaqueLookup> {
  const direct = plaques.find((p) => p.id === id)
  const delay = latencyFor(direct)

  return new Promise((resolve) => {
    setTimeout(() => {
      if (direct) {
        resolve({ kind: 'ok', plaque: direct })
        return
      }
      const legacy = legacyEntries.find((e) => e.oldId === id)
      if (legacy) {
        if (legacy.status === 'moved' && legacy.newId) {
          const target = plaques.find((p) => p.id === legacy.newId)
          if (target) {
            resolve({ kind: 'moved', legacy, plaque: target })
            return
          }
        }
        resolve({ kind: 'withdrawn', legacy })
        return
      }
      resolve({ kind: 'unknown', id })
    }, delay)
  })
}

export interface CompareResult {
  a: PlaqueLookup
  b: PlaqueLookup
}

// 对照页一次取两件, 两件各自延迟, 整体等最慢的一件
export function fetchCompare(aId: string, bId: string): Promise<CompareResult> {
  return Promise.all([fetchPlaque(aId), fetchPlaque(bId)]).then(([a, b]) => ({
    a,
    b,
  }))
}
