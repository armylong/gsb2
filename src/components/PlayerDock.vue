<script setup lang="ts">
import { computed } from 'vue'
import { RouterLink } from 'vue-router'
import { audition } from '../audio/manager'
import { getClipDef } from '../audio/library'
import AuditionButton from './AuditionButton.vue'
import ProgressSeek from './ProgressSeek.vue'

/**
 * 全局底部播放条：翻到任意课程页都在，始终呈现「当前选中的那一条」。
 * 它是同一条样音的第三个控制面（列表行 / 展开说明 / 播放条），
 * 状态全部来自管理器；离开课程页后它仍能看出播放是在继续还是已停住。
 */
const activeId = computed(() => audition.state.activeId)
const def = computed(() => (activeId.value ? getClipDef(activeId.value) : null))
const rt = computed(() => (activeId.value ? audition.runtime(activeId.value) : null))
const queue = computed(() => audition.state.queue)

const routeName = computed(() => {
  switch (def.value?.source) {
    case 'words':
      return 'words'
    case 'sentences':
      return 'sentences'
    case 'drill':
      return 'drill'
    default:
      return 'home'
  }
})

const currentTokenText = computed(() => {
  if (!def.value || !rt.value) return ''
  return def.value.tokens[rt.value.tokenIndex]?.text ?? ''
})

const stateLabel = computed(() => {
  switch (rt.value?.status) {
    case 'playing':
      return '正在播放'
    case 'loading':
      return '准备中…'
    case 'paused':
      return '已暂停'
    case 'error':
      return '读取失败'
    case 'ended':
      return '已播完'
    case 'ready':
      return '已就绪'
    default:
      return ''
  }
})
</script>

<template>
  <transition name="dock">
    <aside v-if="activeId && def && rt" class="dock" aria-label="当前试听播放条">
      <div class="dock__inner">
        <div class="dock__info">
          <span class="dock__badge" :data-status="rt.status">
            <span class="status-dot" aria-hidden="true"></span>
            {{ stateLabel }}
          </span>
          <div class="dock__titles">
            <p class="dock__title">{{ def.title }}</p>
            <p class="dock__sub">
              <template v-if="queue">
                队列「{{ queue.label }}」· 第 {{ queue.index + 1 }}/{{ queue.ids.length }} 段
                <span v-if="currentTokenText" class="dock__token">当前词句：{{ currentTokenText }}</span>
              </template>
              <template v-else>
                {{ def.text }}
                <RouterLink :to="{ name: routeName }" class="dock__link">回到对应课程页</RouterLink>
              </template>
            </p>
          </div>
        </div>

        <div class="dock__seek">
          <ProgressSeek :id="activeId" compact />
        </div>

        <AuditionButton :id="activeId" size="lg" variant="solid" show-status />
      </div>
    </aside>
  </transition>
</template>
