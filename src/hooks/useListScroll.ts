import { useEffect, useRef } from 'react'

// 列表位置按展区存进 sessionStorage:
// 前进/后退回到展区页时, 恢复当时滚到的位置; 关掉标签页即清, 不污染长期存储。
const PREFIX = 'gp.scroll.'

function isScrollable(el: HTMLElement): boolean {
  const style = getComputedStyle(el)
  return /(auto|scroll|overlay)/.test(style.overflowY) && el.scrollHeight > el.clientHeight
}

/** 从页面节点向上找真正会滚的祖先; 找不到就退回文档级滚动元素 */
function getScrollParent(el: HTMLElement | null): HTMLElement {
  let cur = el?.parentElement ?? null
  while (cur) {
    if (isScrollable(cur)) return cur
    cur = cur.parentElement
  }
  return document.scrollingElement as HTMLElement
}

export function useListScroll(key: string, enabled: boolean) {
  const contentRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    if (!enabled) return
    // ref 挂在页面内容 div 上, 真正的滚动容器是外壳的 .main, 必须向上找
    const scroller = getScrollParent(contentRef.current)
    const storageKey = PREFIX + key
    const rafIds: number[] = []

    // 恢复: 双 rAF 等列表渲染、容器高度撑开后再滚, 否则会被夹回 0;
    // 再隔两帧校正一次, 兜底字体/布局晚到导致的偏差。
    const saved = Number(sessionStorage.getItem(storageKey) ?? '0')
    if (saved > 0) {
      rafIds.push(
        requestAnimationFrame(() =>
          rafIds.push(requestAnimationFrame(() => scroller.scrollTo({ top: saved }))),
        ),
      )
      rafIds.push(
        requestAnimationFrame(() =>
          rafIds.push(
            requestAnimationFrame(() => {
              if (Math.abs(scroller.scrollTop - saved) > 2) scroller.scrollTo({ top: saved })
            }),
          ),
        ),
      )
    }

    // 实时(帧节流)保存。不能在 cleanup 里存: 路由切换时滚动容器会先复位到 0,
    // cleanup 再 save 会把正确位置覆盖成 0。
    let ticking = false
    const onScroll = () => {
      if (ticking) return
      ticking = true
      requestAnimationFrame(() => {
        sessionStorage.setItem(storageKey, String(scroller.scrollTop))
        ticking = false
      })
    }
    const flush = () => sessionStorage.setItem(storageKey, String(scroller.scrollTop))

    scroller.addEventListener('scroll', onScroll, { passive: true })
    window.addEventListener('pagehide', flush)
    return () => {
      rafIds.forEach(cancelAnimationFrame)
      scroller.removeEventListener('scroll', onScroll)
      window.removeEventListener('pagehide', flush)
    }
  }, [key, enabled])

  return { contentRef }
}
