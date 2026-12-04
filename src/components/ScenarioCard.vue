<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { CardContent, ContentSetId, FrameId, TierName } from '../types'
import type { CardRegistry } from '../lib/registry'
import { detectClip } from '../lib/dom'

const props = defineProps<{
  content: CardContent
  frame: FrameId
  tier: TierName
  contentSet: ContentSetId
  breakpointsVersion: number
  registry: CardRegistry
  located: boolean
}>()

const rootEl = ref<HTMLElement | null>(null)
const hasOverflow = ref(false)
let ro: ResizeObserver | null = null

function measure() {
  const el = rootEl.value
  if (!el) return
  const next = detectClip(el)
  if (next !== hasOverflow.value) hasOverflow.value = next
  props.registry.report({
    frame: props.frame,
    cardId: props.content.id,
    hasOverflow: next,
    width: el.clientWidth,
    tier: props.tier,
    contentSet: props.contentSet,
  })
}

onMounted(() => {
  ro = new ResizeObserver(measure)
  if (rootEl.value) ro.observe(rootEl.value)
  measure()
})

onBeforeUnmount(() => ro?.disconnect())

// 档位切换、素材切换后内容盒会变化，下一帧再量一次
watch(
  () => [props.tier, props.contentSet, props.breakpointsVersion],
  () => requestAnimationFrame(measure),
)

const classes = computed(() => [
  'dc',
  `dc--${props.tier}`,
  { 'is-large': props.contentSet === 'large', 'dc--clipped': hasOverflow.value, 'dc--located': props.located },
])
</script>

<template>
  <article
    ref="rootEl"
    :class="classes"
    :data-card-id="content.id"
    :data-frame="frame"
    :data-tier="tier"
  >
    <div class="dc__media" :style="{ '--dc-tone': content.imageTone }">{{ content.imageLabel }}</div>
    <div class="dc__body">
      <h3 class="dc__title">{{ content.title }}</h3>
      <p class="dc__note">{{ content.note }}</p>
      <button type="button" class="dc__action" :title="content.actionLabel">
        {{ content.actionLabel }}
      </button>
    </div>
  </article>
</template>
