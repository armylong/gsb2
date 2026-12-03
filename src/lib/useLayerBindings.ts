import { computed, onBeforeUnmount, ref, watch, type Ref } from 'vue'
import type { LayerConfigs, LayerId, StopMode } from '../types'
import { LAYER_LABELS, LAYER_ORDER } from '../types'
import { EventRecorder, describeElement, phaseOf } from './recorder'

interface BindingOptions {
  paneId: string
  paneRoot: Ref<HTMLElement | null>
  configs: Ref<LayerConfigs>
  recorder: EventRecorder
  /** 自增即清空 once 消耗状态（恢复起始样例） */
  resetToken: Ref<number>
}

/**
 * 层监听绑定（单对委托监听 + 实时读配置）。
 *
 * 在 paneRoot 上只注册「一个捕获、一个冒泡」监听，整个生命周期不重挂，
 * 因此绝不会出现同一事件被多个陈旧闭包重复处理。每次点击沿 composedPath
 * 找到带 data-layer 的节点，实时读取该层当前配置并执行；window/document 额外
 * 各挂一对。once 用 Map 按 DOM 节点记录：
 * - 同一节点移走/放回（同一对象）：once 状态保留
 * - 重置（resetToken）：清空 Map，once 重新可用，DOM 与监听都不变
 */
export function useLayerBindings(options: BindingOptions): {
  consumedByLayer: Ref<Record<LayerId, boolean>>
} {
  const { paneRoot, configs, recorder, resetToken } = options
  // once 已触发的节点 → 所在层。Map 可枚举以驱动徽章，键是 DOM 节点对象：
  // 同一节点移走/放回状态保留；重置清空后 once 重新可用
  const firedMap = new Map<EventTarget, LayerId>()
  const consumedVersion = ref(0)

  let rootController: AbortController | null = null
  const globalControllers = new Map<LayerId, AbortController>()

  function noteOf(cfg: LayerConfigs[LayerId]): string {
    const parts: string[] = [cfg.capture ? '捕获阶段' : '冒泡阶段']
    if (cfg.once) parts.push('once')
    if (cfg.preventDefault) parts.push('preventDefault')
    if (cfg.stop !== 'none') {
      parts.push(cfg.stop === 'stop' ? 'stopPropagation' : 'stopImmediatePropagation')
    }
    return parts.join(' · ')
  }

  function runLayer(
    e: MouseEvent,
    layer: LayerId,
    node: EventTarget,
    phase: 'capture' | 'target' | 'bubble',
  ): boolean {
    // 同一事件同一节点只处理一次：捕获/冒泡两个委托监听可能都经过这里，
    // 去重必须在 once 判断之前，否则第一次写入 firedMap 后第二次会误判为 once 耗尽
    const seen = e as MouseEvent & { __seenLayers?: Set<EventTarget> }
    if (!seen.__seenLayers) seen.__seenLayers = new Set()
    if (seen.__seenLayers.has(node)) return false
    seen.__seenLayers.add(node)

    const cfg = configs.value[layer]
    if (cfg.once && firedMap.has(node)) return false

    const opId = recorder.ensureOpFor(e)
    if (opId < 0) return false

    const order = recorder.nextOrder()
    const label = node === window ? 'window' : node === document ? 'document'
      : node instanceof Element ? describeElement(node) : String(node)
    recorder.pushInvocation({
      order,
      layer,
      currentTarget: label,
      phase,
      kind: 'dom-listener',
      note: noteOf(cfg),
    }, opId)

    if (cfg.once) {
      firedMap.set(node, layer)
      consumedVersion.value += 1
    }
    if (cfg.preventDefault) e.preventDefault()
    if (cfg.stop === 'stop') {
      e.stopPropagation()
      recorder.markStopped(order)
      return true
    }
    if (cfg.stop === 'immediate') {
      e.stopImmediatePropagation()
      recorder.markStopped(order)
      return true
    }
    return false
  }

  /** 事件路径上本 pane 内的 data-layer 节点，外→里排序 */
  function layerChain(e: MouseEvent): { layer: LayerId; node: Element }[] {
    const root = paneRoot.value
    if (!root || !(e.target instanceof Element) || !root.contains(e.target)) return []
    const chain: { layer: LayerId; node: Element }[] = []
    for (const el of e.composedPath()) {
      if (!(el instanceof Element)) continue
      const layer = el.getAttribute('data-layer') as LayerId | null
      if (layer && (LAYER_ORDER as string[]).includes(layer)) {
        chain.push({ layer, node: el })
      }
    }
    return chain.reverse()
  }

  function handleDelegated(e: MouseEvent, phase: 'capture' | 'bubble'): void {
    if (e.target instanceof Element && e.target.closest('[data-ui]')) return
    const chain = layerChain(e)
    if (chain.length === 0) return
    // 捕获委托在业务 stopPropagation 之前触发，能看到全部层；
    // 冒泡委托可能被业务 stop 截断（这本身正是要演示的现象），此时只剩捕获期已记账的层
    const ordered = phase === 'capture' ? chain : [...chain].reverse()
    for (const { layer, node } of ordered) {
      const cfg = configs.value[layer]
      // 捕获委托：处理所有层（先于业务 stop 记账）；冒泡委托：只处理配置为冒泡的层，
      // 且若事件已被 stop，则冒泡链上的外层节点本就收不到，浏览器不会再派发，这里自然跳过
      if (phase === 'bubble' && cfg.capture) continue
      const eventPhase = e.target === node ? 'target' : phase
      const stopped = runLayer(e, layer, node, eventPhase)
      if (stopped) break
    }
  }

  function attachGlobal(): void {
    globalControllers.forEach((c) => c.abort())
    globalControllers.clear()
    for (const layer of ['window', 'document'] as const) {
      const target: EventTarget = layer === 'window' ? window : document
      const controller = new AbortController()
      globalControllers.set(layer, controller)
      const cfg = configs.value[layer]
      target.addEventListener(
        'click',
        (raw: Event) => {
          const e = raw as MouseEvent
          if (e.target instanceof Element && e.target.closest('[data-ui]')) return
          if (!(e.target instanceof Element) ||
              !e.target.closest(`[data-pane="${options.paneId}"]`)) return
          runLayer(e, layer, target, phaseOf(e, target))
        },
        { capture: cfg.capture, signal: controller.signal },
      )
    }
  }

  function attachDelegated(): void {
    rootController?.abort()
    rootController = new AbortController()
    const root = paneRoot.value
    if (!root) return
    root.addEventListener('click', (e) => handleDelegated(e as MouseEvent, 'capture'), {
      capture: true,
      signal: rootController.signal,
    })
    root.addEventListener('click', (e) => handleDelegated(e as MouseEvent, 'bubble'), {
      capture: false,
      signal: rootController.signal,
    })
  }

  function bindNow(): void {
    attachGlobal()
    attachDelegated()
  }

  function resetOnce(): void {
    firedMap.clear()
    consumedVersion.value += 1
  }

  // 响应式的每层 once 耗尽状态：computed 追踪 consumedVersion，
  // 作为 prop 传给子组件后仍能驱动其模板更新
  const consumedByLayer = computed<Record<LayerId, boolean>>(() => {
    void consumedVersion.value
    const result = {} as Record<LayerId, boolean>
    for (const layer of LAYER_ORDER) result[layer] = false
    for (const l of firedMap.values()) result[l] = true
    return result
  })

  // 监听只挂一次；节点移动不影响委托，配置变化在回调里实时读 ref
  watch([paneRoot], () => bindNow(), { immediate: true, flush: 'post' })
  // 重置只清 once 标记，不动监听
  watch(resetToken, () => resetOnce())

  onBeforeUnmount(() => {
    rootController?.abort()
    globalControllers.forEach((c) => c.abort())
  })

  return { consumedByLayer }
}

export function stopModeLabel(mode: StopMode): string {
  if (mode === 'stop') return 'stopPropagation'
  if (mode === 'immediate') return 'stopImmediatePropagation'
  return '不拦截'
}

export { LAYER_LABELS }
