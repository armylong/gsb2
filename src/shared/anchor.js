// 滚动锚定：异步内容提交前后，把指定行在滚动视口里的位置对齐到同一偏移。
// 做法是在 DOM 变更前记录行相对滚动容器视口顶的 y，变更并完成布局后
// 同步修正 scrollTop（在浏览器绘制前完成，用户看不到跳动），再回读残差。
// 不依赖浏览器自带 scroll anchoring，保证 3px 预算可测量、可回放。

export const READ_OFFSET = 190 // 恢复/定位时，目标行距离滚动容器视口顶的期望像素

export function rowEl(scroller, lineId) {
  if (!lineId) return null
  return scroller.querySelector(`[data-line-id="${cssEscape(lineId)}"]`)
}

function cssEscape(value) {
  // lineId 形如 s03-l09，本身合法；仍做一次稳妥转义。
  if (window.CSS?.escape) return window.CSS.escape(value)
  return String(value).replace(/(["\\])/g, '\\$1')
}

// 行顶相对于滚动容器可视顶的距离（px）。
export function relativeTop(scroller, el) {
  if (!scroller || !el) return null
  const s = scroller.getBoundingClientRect()
  const r = el.getBoundingClientRect()
  return r.top - s.top
}

export function nextFrame() {
  return new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
}

/**
 * 在一次 reader 重渲染前后保持锚点行位置。
 * @returns {{beforeY:number|null, afterY:number|null, shiftedPx:number, residualPx:number}}
 */
export function preserveAnchor(scroller, lineId, measureBefore) {
  const beforeEl = rowEl(scroller, lineId)
  const beforeY = measureBefore != null ? measureBefore : relativeTop(scroller, beforeEl)
  return { beforeY }
}

export function compensateAfterRender(scroller, lineId, beforeY) {
  const afterEl = rowEl(scroller, lineId)
  const afterY = relativeTop(scroller, afterEl)
  let shiftedPx = 0
  if (beforeY != null && afterY != null) {
    shiftedPx = afterY - beforeY
    if (Math.abs(shiftedPx) > 0.01) {
      scroller.scrollTop += shiftedPx
    }
  }
  const finalEl = rowEl(scroller, lineId)
  const finalY = relativeTop(scroller, finalEl)
  const residualPx = beforeY != null && finalY != null ? Math.abs(finalY - beforeY) : null
  return { beforeY, afterY, shiftedPx: Math.round(shiftedPx * 100) / 100, residualPx: residualPx == null ? null : Math.round(residualPx * 100) / 100 }
}

// 直接把某行放到距容器顶 offsetPx 的阅读位置（用于恢复复核位置、换语言定位）。
export function placeLineAt(scroller, lineId, offsetPx = READ_OFFSET) {
  const el = rowEl(scroller, lineId)
  if (!el) return null
  const y = relativeTop(scroller, el)
  if (y == null) return null
  scroller.scrollTop += y - offsetPx
  const finalY = relativeTop(scroller, rowEl(scroller, lineId))
  return { wantedOffset: offsetPx, actualOffset: finalY == null ? null : Math.round(finalY * 100) / 100, residualPx: finalY == null ? null : Math.abs(finalY - offsetPx) }
}

// 找到滚动视口参考线（容器顶 + referenceY）最近的行 id —— “当前可见行”的定义。
export function visibleLineAtReference(scroller, referenceY = 150) {
  const rows = [...scroller.querySelectorAll('[data-line-id]')]
  if (!rows.length) return null
  let best = null
  let bestDist = Infinity
  for (const el of rows) {
    const y = relativeTop(scroller, el)
    if (y == null) continue
    const dist = Math.abs(y - referenceY)
    if (dist < bestDist) {
      bestDist = dist
      best = el
    }
  }
  return best ? { lineId: best.dataset.lineId, el: best, offsetY: Math.round(relativeTop(scroller, best) * 10) / 10 } : null
}
