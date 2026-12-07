import { onBeforeUnmount, onMounted, ref } from 'vue'

/** 响应式读取媒体查询，浏览器/系统设置变化时自动更新。 */
export function useMediaQuery(query: string) {
  const matches = ref(false)
  let mql: MediaQueryList | null = null
  const update = (e: MediaQueryListEvent | MediaQueryList) => {
    matches.value = e.matches
  }
  onMounted(() => {
    mql = window.matchMedia(query)
    matches.value = mql.matches
    mql.addEventListener('change', update)
  })
  onBeforeUnmount(() => {
    mql?.removeEventListener('change', update)
  })
  return matches
}
