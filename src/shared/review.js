// 导演保存的复核位置：{ sceneId, lang, lineId, pinnedAt }
// 只存稳定身份（场次 id + 语言 + 行 id），不存像素滚动量——
// 因为长行折行、窗口宽度变化都会改变像素位置，身份才能跨重开/换语言对应同一条发言。

export const REVIEW_KEY = 'festival-rehearsal:review:v1'

export function loadReview(storage = localStorage) {
  try {
    const raw = storage.getItem(REVIEW_KEY)
    if (!raw) return null
    const obj = JSON.parse(raw)
    if (
      obj &&
      typeof obj.sceneId === 'string' &&
      typeof obj.lang === 'string' &&
      typeof obj.lineId === 'string' &&
      /^s\d{2}-l\d{2}$/.test(obj.lineId) &&
      obj.lineId.startsWith(`${obj.sceneId}-`)
    ) {
      return { sceneId: obj.sceneId, lang: obj.lang, lineId: obj.lineId, pinnedAt: obj.pinnedAt ?? null }
    }
    return null
  } catch {
    return null
  }
}

export function saveReview(review, storage = localStorage) {
  const value = { ...review, pinnedAt: review.pinnedAt ?? new Date().toISOString() }
  storage.setItem(REVIEW_KEY, JSON.stringify(value))
  return value
}

export function clearReview(storage = localStorage) {
  storage.removeItem(REVIEW_KEY)
}
