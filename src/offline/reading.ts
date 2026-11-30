import type { GuideVersion, ReadingPosition } from '../types'

/**
 * 换版时把旧位置映射到新清单：
 * 1. 同 id 卡片仍在 → 原位置继续
 * 2. 旧卡被拆成多张（splitFrom 指向旧 id）→ 落到拆出的第一张，顶部开始
 * 3. 都找不到 → 回到开头
 */
export function mapPosition(
  pos: ReadingPosition | undefined,
  oldManifest: GuideVersion,
  newManifest: GuideVersion,
): ReadingPosition | undefined {
  if (!pos) return undefined
  const same = newManifest.cards.find((c) => c.id === pos.cardId)
  if (same) return { ...pos, cardTitle: same.title }

  const splitFirst = newManifest.cards.find((c) => c.splitFrom === pos.cardId)
  if (splitFirst) {
    return {
      cardId: splitFirst.id,
      cardTitle: splitFirst.title,
      offset: 0,
      updatedAt: Date.now(),
    }
  }

  // 兜底：按旧卡片在清单中的相对位置找一张
  const oldIndex = oldManifest.cards.findIndex((c) => c.id === pos.cardId)
  const ratio = oldIndex >= 0 ? oldIndex / Math.max(1, oldManifest.cards.length - 1) : 0
  const target = newManifest.cards[Math.min(newManifest.cards.length - 1, Math.round(ratio * (newManifest.cards.length - 1)))]
  return target ? { cardId: target.id, cardTitle: target.title, offset: 0, updatedAt: Date.now() } : undefined
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
  return `${(n / 1024 / 1024).toFixed(2)} MB`
}
