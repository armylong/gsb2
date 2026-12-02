/**
 * 测量 textarea 内选区的视口坐标。
 * textarea 是替换元素，window.getSelection 拿不到内部选区，
 * 用一个同样式的隐藏 mirror div + 零宽标记 span 测量光标在文本框内的偏移，
 * 再加上 textarea 自身的视口位置，得到绝对视口坐标。
 */
export interface SelectionRect {
  /** 选区中点的视口 x */
  left: number
  /** 选区顶部视口 y */
  top: number
  /** 选区底部视口 y */
  bottom: number
}

const ZWSP = '​'

/** 返回光标落点相对 mirror 边框盒左上角的偏移（与 textarea 内部偏移同口径） */
function measureCaretOffset(ta: HTMLTextAreaElement, pos: number): { x: number; y: number; height: number } {
  const mirror = document.createElement('div')
  const cs = window.getComputedStyle(ta)
  const props = [
    'box-sizing', 'width', 'padding-left', 'padding-right', 'padding-top', 'padding-bottom',
    'border-left-width', 'border-right-width', 'border-top-width', 'border-bottom-width',
    'font-family', 'font-size', 'font-weight', 'font-style', 'line-height', 'letter-spacing',
    'word-spacing', 'text-transform', 'text-indent', 'white-space', 'word-wrap',
    'overflow-wrap', 'tab-size', 'direction',
  ]
  for (const p of props) {
    mirror.style.setProperty(p, cs.getPropertyValue(p))
  }
  mirror.style.position = 'fixed'
  mirror.style.left = '0'
  mirror.style.top = '0'
  mirror.style.visibility = 'hidden'
  mirror.style.pointerEvents = 'none'
  mirror.style.whiteSpace = 'pre-wrap'
  mirror.style.wordWrap = 'break-word'
  mirror.style.overflowWrap = 'break-word'
  mirror.style.overflow = 'hidden'
  mirror.style.height = 'auto'
  mirror.style.maxHeight = 'none'
  mirror.textContent = ta.value.slice(0, pos)

  const marker = document.createElement('span')
  marker.textContent = ZWSP
  mirror.appendChild(marker)
  document.body.appendChild(mirror)
  const mr = marker.getBoundingClientRect()
  const mir = mirror.getBoundingClientRect()
  mirror.remove()

  const lh = parseFloat(cs.lineHeight)
  return {
    x: mr.left - mir.left,
    y: mr.top - mir.top,
    height: Number.isFinite(lh) && lh > 0 ? lh : mr.height || 20,
  }
}

export function measureSelectionRect(ta: HTMLTextAreaElement, start: number, end: number): SelectionRect {
  const taRect = ta.getBoundingClientRect()
  try {
    const s = measureCaretOffset(ta, start)
    const e = measureCaretOffset(ta, end)
    const scrollY = ta.scrollTop || 0
    const scrollX = ta.scrollLeft || 0
    return {
      left: taRect.left + (s.x + e.x) / 2 - scrollX,
      top: taRect.top + Math.min(s.y, e.y) - scrollY,
      bottom: taRect.top + Math.max(s.y + s.height, e.y + e.height) - scrollY,
    }
  } catch {
    return {
      left: taRect.left + 60,
      top: taRect.top + 24,
      bottom: taRect.top + 48,
    }
  }
}
