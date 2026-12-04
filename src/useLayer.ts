import { onBeforeUnmount, onMounted, watch, type Ref } from 'vue'
import type { LayerId, PanelStore } from './panelStore'

/**
 * 把某个 DOM 元素注册为某一层，按当前配置挂上原生 click 监听。
 * capture / once 属于 addEventListener 的注册选项，改动后必须重新注册；
 * once 的消耗记在元素实例上 —— 元素被移走再挂回时会重新生效（这正是要演练的点）。
 */
export function useLayer(
  el: Ref<HTMLElement | null>,
  layerId: LayerId,
  cardName: string,
  store: PanelStore,
) {
  const key = `${layerId}@${cardName}`
  let listener: ((e: Event) => void) | null = null
  let attachedCapture = false
  let firedOnce = false

  function attach() {
    const node = el.value
    if (!node || listener) return
    const cfg = store.configs[layerId]
    if (cfg.once && firedOnce) return
    attachedCapture = cfg.capture
    listener = (e: Event) => {
      const notes: string[] = []
      if (cfg.once) {
        firedOnce = true
        store.markConsumed(key)
        notes.push('只收一次：本元素此后不再响应')
      }
      if (cfg.prevent) {
        e.preventDefault()
        notes.push('已阻止默认动作')
      }
      if (cfg.stop) {
        e.stopPropagation()
        notes.push('已阻止继续传递')
      }
      store.recordStep(e, layerId, cardName, notes)
    }
    node.addEventListener('click', listener, { capture: attachedCapture, once: cfg.once })
  }

  function detach() {
    if (listener && el.value) {
      el.value.removeEventListener('click', listener, { capture: attachedCapture })
    }
    listener = null
  }

  onMounted(() => {
    // 元素重新挂载 = 新的监听器注册，once 重新生效
    firedOnce = false
    attach()
  })
  onBeforeUnmount(detach)

  watch(
    () => ({ ...store.configs[layerId] }),
    () => {
      detach()
      attach()
    },
  )

  // 恢复起始样例后，once 消耗一并清零
  watch(
    () => store.state.resetToken,
    () => {
      firedOnce = false
      detach()
      attach()
    },
  )
}
