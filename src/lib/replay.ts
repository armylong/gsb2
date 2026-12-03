import { tagReplayEvent } from './recorder'
import type { InputKind } from '../types'

export interface ReplayResult {
  ok: boolean
  message: string
}

/**
 * 重演上一次操作：
 * - 指针：派发完整的 pointerdown / pointerup / click 合成序列，带点击坐标
 * - 键盘：先聚焦，再调用元素原生 click()（浏览器对按钮/链接的键盘激活等价路径，detail=0）
 */
export function replayLast(selector: string, kind: InputKind): ReplayResult {
  const el = document.querySelector(selector)
  if (!(el instanceof HTMLElement)) {
    return { ok: false, message: '找不到上次激活的元素（可能已被移走）' }
  }

  if (kind === 'replay-keyboard') {
    el.focus()
    // 原生键盘激活等价路径（detail=0）；打标记让记录器识别为键盘重演
    const click = new MouseEvent('click', { bubbles: true, cancelable: true, view: window, detail: 0 })
    tagReplayEvent(click, 'replay-keyboard')
    el.dispatchEvent(click)
    return { ok: true, message: `键盘重演：focus + click() → ${describe(el)}` }
  }

  const rect = el.getBoundingClientRect()
  const cx = rect.left + rect.width / 2
  const cy = rect.top + rect.height / 2
  const init: PointerEventInit = {
    bubbles: true,
    cancelable: true,
    view: window,
    clientX: cx,
    clientY: cy,
    button: 0,
    pointerId: 1,
    pointerType: 'mouse',
    isPrimary: true,
  }
  el.dispatchEvent(new PointerEvent('pointerdown', init))
  el.dispatchEvent(new PointerEvent('pointerup', init))
  const click = new MouseEvent('click', { ...init, detail: 1 })
  tagReplayEvent(click, 'replay-pointer')
  el.dispatchEvent(click)
  return { ok: true, message: `指针重演：合成事件 → ${describe(el)}` }
}

function describe(el: Element): string {
  const name = el.getAttribute('data-name')
  return name ? name : el.tagName.toLowerCase()
}
