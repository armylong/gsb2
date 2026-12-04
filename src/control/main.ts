import { createApp, defineComponent, h, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { Breakpoints, ContentSetId, FrameId, WorkbenchState } from '../types'
import { buildCardCss, tierForWidth, TIER_LABEL } from '../lib/card-css'
import { contentFor } from '../lib/registry'
import { detectClip } from '../lib/dom'

/**
 * 对照组：这是一个独立窗口（iframe），卡片排版只跟随 *窗口宽度*，
 * 用 @media 查询——也就是事故页面里的写法。
 */
const Frame: FrameId = 'viewport'

const ControlApp = defineComponent({
  name: 'ControlApp',
  setup() {
    const bp = ref<Breakpoints>({ b1: 420, b2: 640 })
    const set = ref<ContentSetId>('normal')
    const viewportWidth = ref(document.documentElement.clientWidth)
    const overflow = ref(false)
    const located = ref(false)
    let locateTimer = 0
    let ro: ResizeObserver | null = null
    const cardEl = ref<HTMLElement | null>(null)

    const styleEl = document.createElement('style')
    document.head.appendChild(styleEl)
    watch(
      bp,
      (v) => {
        styleEl.textContent = buildCardCss(v, 'media')
      },
      { deep: true, immediate: true },
    )

    function report() {
      viewportWidth.value = document.documentElement.clientWidth
      const el = cardEl.value
      const next = el ? detectClip(el) : false
      overflow.value = next
      parent.postMessage(
        {
          source: 'cq-control',
          kind: 'report',
          frame: Frame,
          width: viewportWidth.value,
          hasOverflow: next,
          tier: tierForWidth(viewportWidth.value, bp.value),
          contentSet: set.value,
        },
        location.origin,
      )
    }

    function onMessage(ev: MessageEvent) {
      if (ev.origin !== location.origin) return
      const data = ev.data
      if (!data || data.target !== 'cq-control') return
      if (data.kind === 'state') {
        const s = data.state as WorkbenchState
        bp.value = { ...s.breakpoints }
        set.value = s.contentSet
        requestAnimationFrame(report)
      } else if (data.kind === 'locate') {
        located.value = false
        requestAnimationFrame(() => {
          located.value = true
          window.clearTimeout(locateTimer)
          locateTimer = window.setTimeout(() => (located.value = false), 2200)
        })
      }
    }

    onMounted(() => {
      window.addEventListener('resize', report)
      window.addEventListener('message', onMessage)
      ro = new ResizeObserver(() => report())
      if (cardEl.value) ro.observe(cardEl.value)
      parent.postMessage({ source: 'cq-control', kind: 'ready' }, location.origin)
      report()
    })

    onBeforeUnmount(() => {
      window.removeEventListener('resize', report)
      window.removeEventListener('message', onMessage)
      ro?.disconnect()
    })

    watch([bp, set], () => requestAnimationFrame(report), { deep: true })

    return () => {
      const item = contentFor(set.value)[0]
      const tier = tierForWidth(viewportWidth.value, bp.value)
      return h('div', { class: 'ctl' }, [
        h('div', { class: 'ctl__head' }, [
          h('strong', { class: 'ctl__tag' }, '对照组 · @media（只认窗口）'),
          h(
            'span',
            { class: 'ctl__w' },
            `本窗口宽 ${Math.round(viewportWidth.value)}px · 命中：${TIER_LABEL[tier]}`,
          ),
        ]),
        h(
          'article',
          {
            ref: cardEl,
            class: [
              'dc',
              `dc--${tier}`,
              { 'is-large': set.value === 'large', 'dc--clipped': overflow.value, 'dc--located': located.value },
            ],
            'data-card-id': item.id,
            'data-frame': Frame,
            'data-tier': tier,
          },
          [
            h('div', { class: 'dc__media', style: { '--dc-tone': item.imageTone } }, item.imageLabel),
            h('div', { class: 'dc__body' }, [
              h('h3', { class: 'dc__title' }, item.title),
              h('p', { class: 'dc__note' }, item.note),
              h(
                'button',
                { type: 'button', class: 'dc__action', title: item.actionLabel },
                item.actionLabel,
              ),
            ]),
          ],
        ),
      ])
    }
  },
})

const app = createApp(ControlApp)
app.mount('#app')
