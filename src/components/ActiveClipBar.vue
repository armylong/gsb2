<script setup lang="ts">
import { computed } from 'vue'
import { audition } from '../audio/manager'
import { getClipDef } from '../audio/library'
import AuditionButton from './AuditionButton.vue'

/**
 * 列表顶部的「当前选中」条：当本页有正在操作的样音时出现，
 * 提供该条目的又一个控制面；与行内按钮、展开面板播放器、全局播放条同源同步。
 */
const props = defineProps<{ source: 'words' | 'sentences' | 'drill' }>()

const activeId = computed(() => audition.state.activeId)
const def = computed(() => {
  const id = activeId.value
  if (!id) return null
  const d = getClipDef(id)
  return d.source === props.source ? d : null
})
const rt = computed(() => (def.value ? audition.runtime(def.value.id) : null))

const statusLabel = computed(() => {
  switch (rt.value?.status) {
    case 'loading':
      return '准备中，可切换其他条目'
    case 'playing':
      return '播放中（本页只响这一条）'
    case 'paused':
      return '已暂停，进度已保留'
    case 'error':
      return '读取失败，可重试或改听其他条'
    case 'ended':
      return '已播完'
    case 'ready':
      return '已准备好（晚到加载未自动播放）'
    default:
      return ''
  }
})
</script>

<template>
  <div v-if="def && rt" class="active-bar card" role="region" :aria-label="`列表顶部当前试听：${def.ariaName}`">
    <div class="active-bar__text">
      <p class="active-bar__title">
        <span class="status-dot" :data-status="rt.status" aria-hidden="true"></span>
        {{ def.title }}
      </p>
      <p class="active-bar__status" :data-status="rt.status">{{ statusLabel }}</p>
    </div>
    <AuditionButton :id="def.id" size="lg" variant="soft" show-status />
  </div>
  <div v-else class="active-bar active-bar--empty card">
    <p>还没有选中试听条目 —— 点击下方任意词语的播放按钮开始；用 <kbd>↑</kbd><kbd>↓</kbd> 也可以切换。</p>
  </div>
</template>
