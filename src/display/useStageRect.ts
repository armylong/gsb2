import { onBeforeUnmount, onMounted, type Ref } from 'vue'
import { clientToLogical, pxPerLogical, type Rect } from './stage'

/** Track an element's rendered box so pointer events map to logical coordinates. */
export function useStageRect(el: Ref<HTMLElement | null>) {
  let observer: ResizeObserver | null = null
  let rect: Rect = { left: 0, top: 0, width: 0, height: 0 }

  const measure = () => {
    if (!el.value) return
    const r = el.value.getBoundingClientRect()
    rect = { left: r.left, top: r.top, width: r.width, height: r.height }
  }

  onMounted(() => {
    measure()
    observer = new ResizeObserver(measure)
    if (el.value) observer.observe(el.value)
    window.addEventListener('scroll', measure, { passive: true })
    window.addEventListener('resize', measure)
  })

  onBeforeUnmount(() => {
    observer?.disconnect()
    observer = null
    window.removeEventListener('scroll', measure)
    window.removeEventListener('resize', measure)
  })

  const toLogical = (event: PointerEvent | MouseEvent) =>
    clientToLogical(rect, event.clientX, event.clientY)

  const scale = () => pxPerLogical(rect)

  return { toLogical, measure, scale }
}
