<script setup lang="ts">
import { computed, inject } from 'vue'
import { SEL_KEY, type FNode } from '../fragments'
import { tokenDisplay } from '../store'
import type { Mode, ResMap } from '../theme/resolve'

const props = defineProps<{
  node: FNode
  res: ResMap
  mode: Mode
  path: string
}>()

const sel = inject(SEL_KEY)

const tokensUsed = computed(() =>
  [
    props.node.bg,
    props.node.fg,
    props.node.bd,
    props.node.hover?.bg,
    props.node.hover?.fg,
    props.node.selected?.bg,
    props.node.selected?.fg,
  ].filter((t): t is string => !!t),
)

const staleHere = computed(() =>
  tokensUsed.value.filter((t) => tokenDisplay(props.res, props.mode, t).stale),
)

function css(token: string | undefined): string | undefined {
  return token ? tokenDisplay(props.res, props.mode, token).css : undefined
}

const styleVars = computed<Record<string, string>>(() => {
  const v: Record<string, string> = {}
  const n = props.node
  if (n.bg) v['--bg'] = css(n.bg)!
  if (n.fg) v['--fg'] = css(n.fg)!
  if (n.bd) v['--bd'] = css(n.bd)!
  if (n.hover?.bg) v['--bg-h'] = css(n.hover.bg)!
  if (n.hover?.fg) v['--fg-h'] = css(n.hover.fg)!
  if (n.selected?.bg) v['--bg-sel'] = css(n.selected.bg)!
  if (n.selected?.fg) v['--fg-sel'] = css(n.selected.fg)!
  return v
})

const isSelected = computed(() => sel?.selected.value === props.path)

const classes = computed(() => [
  'n',
  props.node.cls,
  {
    'has-bg': !!props.node.bg,
    'has-fg': !!props.node.fg,
    'has-bd': !!props.node.bd,
    'hov-bg': !!props.node.hover?.bg,
    'hov-fg': !!props.node.hover?.fg,
    'sel-bg': !!props.node.selected?.bg,
    'sel-fg': !!props.node.selected?.fg,
    selectable: !!props.node.selectable,
    sel: isSelected.value,
    stale: staleHere.value.length > 0,
  },
])

function onClick(): void {
  if (props.node.selectable) sel?.select(props.path)
}
</script>

<template>
  <div
    :class="classes"
    :style="styleVars"
    :title="staleHere.length ? `已过期（显示上次有效颜色）：${staleHere.join(', ')}` : undefined"
    @click.stop="onClick"
  >
    <span v-if="node.text">{{ node.text }}</span>
    <FNodeView
      v-for="(child, i) in node.children ?? []"
      :key="i"
      :node="child"
      :res="res"
      :mode="mode"
      :path="`${path}.${i}`"
    />
    <span v-if="staleHere.length" class="stale-tag">过期</span>
  </div>
</template>
