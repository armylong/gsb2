<script setup lang="ts">
import { computed } from 'vue'
import { audition } from '../audio/manager'
import { getClipDef } from '../audio/library'
import AuditionButton from './AuditionButton.vue'
import ProgressSeek from './ProgressSeek.vue'
import TokenLine from './TokenLine.vue'

/**
 * 展开说明里的完整试听面板：大按钮 + 可拖动进度 + 逐词标亮 + 状态/错误。
 * 与列表行内的 AuditionButton 绑定同一条 ClipRuntime，操作任意一边即时同步。
 */
const props = withDefaults(defineProps<{ id: string; showTokens?: boolean }>(), {
  showTokens: true
})

const def = computed(() => getClipDef(props.id))
const rt = computed(() => audition.runtime(props.id))

/** 尚未开始（idle）时不高亮任何词句，避免把「第一个词」误读为正在播放 */
const highlightIndex = computed(() => (rt.value.status === 'idle' ? -1 : rt.value.tokenIndex))

const statusText = computed(() => {
  switch (rt.value.status) {
    case 'loading':
      return `正在用假时间表准备样音（模拟延迟 ${(def.value.prepareMs / 1000).toFixed(1)} 秒），可先操作其他条目`
    case 'playing':
      return '正在播放，高亮词句与声音同步'
    case 'paused':
      return '已暂停：可拖动进度或切换词句，位置与标亮保持一致'
    case 'error':
      return rt.value.error ?? '样音读取失败'
    case 'ended':
      return '播放完成，可重新播放'
    case 'ready':
      return '样音已准备好'
    default:
      return '点击播放试听这条样音'
  }
})
</script>

<template>
  <div class="player" :class="{ 'player--word': def.kind === 'word' }" :data-player-for="id">
    <div class="player__controls">
      <AuditionButton :id="id" size="lg" variant="solid" show-status />
      <div class="player__timeline">
        <ProgressSeek :id="id" />
        <TokenLine v-if="showTokens" :tokens="def.tokens" :active-index="highlightIndex" />
      </div>
    </div>
    <div class="player__status" :data-status="rt.status" role="status">
      <span class="status-dot" aria-hidden="true"></span>
      <span class="player__status-text">{{ statusText }}</span>
      <button
        v-if="rt.status === 'error'"
        type="button"
        class="link-btn"
        @click="audition.primaryAction(id)"
      >
        重试这条
      </button>
    </div>
  </div>
</template>
