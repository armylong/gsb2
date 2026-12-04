import { onBeforeUnmount, onMounted, ref, shallowRef, type Ref } from 'vue'

export interface ElementSize {
  width: number
  height: number
}

/** ResizeObserver 封装：元素自身内容盒尺寸变化时触发（与窗口大小无关） */
export function useElementSize(target: Ref<HTMLElement | null>): Ref<ElementSize> {
  const size = ref<ElementSize>({ width: 0, height: 0 })
  let observer: ResizeObserver | null = null

  onMounted(() => {
    if (!target.value) return
    observer = new ResizeObserver((entries) => {
      const entry = entries[0]
      if (!entry) return
      // contentBoxSize 优先，兜底 contentRect
      const box = entry.contentBoxSize?.[0]
      size.value = box
        ? { width: box.inlineSize, height: box.blockSize }
        : { width: entry.contentRect.width, height: entry.contentRect.height }
    })
    observer.observe(target.value)
  })

  onBeforeUnmount(() => observer?.disconnect())

  return size
}

/** 监听窗口可视区尺寸（对照组用） */
export function useWindowSize(): Ref<ElementSize> {
  const size = shallowRef<ElementSize>({
    width: window.innerWidth,
    height: window.innerHeight,
  })
  const update = () => {
    size.value = { width: window.innerWidth, height: window.innerHeight }
  }
  onMounted(() => window.addEventListener('resize', update))
  onBeforeUnmount(() => window.removeEventListener('resize', update))
  return size
}
