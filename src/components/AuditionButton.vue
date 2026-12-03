<script setup lang="ts">
import { computed } from 'vue'
import { audition } from '../audio/manager'
import { getClipDef } from '../audio/library'

/**
 * 可复用试听按钮：列表行、展开说明里的播放器、底部全局播放条、演练卡片
 * 都使用它。所有状态直接读全局 AuditionManager，因此任意一边操作，
 * 其它同一条样音的控制面会立刻同步（同一个响应式状态源）。
 *
 * 无障碍：aria-label 始终包含「动作 + 对应词句」，例如
 * 「暂停例句「周末的早晨」第 2 段「我先喝一杯温水…」」。
 */
const props = withDefaults(
  defineProps<{
    id: string
    size?: 'sm' | 'md' | 'lg'
    variant?: 'solid' | 'soft' | 'ghost'
    /** 在图标旁显示当前动作文字（播放 / 暂停 / 重试…） */
    showStatus?: boolean
    /** 可见文字（默认不显示，仅图标 + 完整 aria-label） */
    label?: string
  }>(),
  { size: 'md', variant: 'solid', showStatus: false, label: '' }
)

const def = computed(() => getClipDef(props.id))
const rt = computed(() => audition.runtime(props.id))

const verb = computed(() => {
  switch (rt.value.status) {
    case 'playing':
      return '暂停'
    case 'loading':
      return '准备中'
    case 'error':
      return '重试'
    case 'paused':
      return '播放'
    case 'ended':
      return '重新播放'
    case 'ready':
      return '播放'
    default:
      return '播放'
  }
})

const ariaLabel = computed(() => `${verb.value}${def.value.ariaName}`)

const statusText = computed(() => {
  switch (rt.value.status) {
    case 'playing':
      return '暂停'
    case 'loading':
      return '准备中…'
    case 'error':
      return '失败，重试'
    case 'paused':
      return '继续播放'
    case 'ended':
      return '重新播放'
    case 'ready':
      return '播放'
    default:
      return '试听'
  }
})

function onClick(): void {
  audition.primaryAction(props.id)
}
</script>

<template>
  <button
    type="button"
    class="aud-btn"
    :class="[
      `aud-btn--${size}`,
      `aud-btn--${variant}`,
      `is-${rt.status}`,
      { 'aud-btn--with-text': showStatus || !!label || !!$slots.default }
    ]"
    :data-audition-button="id"
    :aria-label="ariaLabel"
    :title="ariaLabel"
    :aria-busy="rt.status === 'loading'"
    @click="onClick"
  >
    <span class="aud-btn__icon" aria-hidden="true">
      <!-- 准备中：旋转等待 -->
      <svg v-if="rt.status === 'loading'" class="ico ico--spin" viewBox="0 0 24 24" width="1em" height="1em">
        <circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="3" opacity="0.25" />
        <path d="M21 12a9 9 0 0 0-9-9" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" />
      </svg>
      <!-- 播放中：暂停双竖条 -->
      <svg v-else-if="rt.status === 'playing'" class="ico" viewBox="0 0 24 24" width="1em" height="1em">
        <rect x="6" y="5" width="4" height="14" rx="1.4" fill="currentColor" />
        <rect x="14" y="5" width="4" height="14" rx="1.4" fill="currentColor" />
      </svg>
      <!-- 失败：感叹号三角 -->
      <svg v-else-if="rt.status === 'error'" class="ico" viewBox="0 0 24 24" width="1em" height="1em">
        <path d="M12 3.5 21.5 20h-19L12 3.5Z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" />
        <path d="M12 10v4.5" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" />
        <circle cx="12" cy="17.2" r="1.3" fill="currentColor" />
      </svg>
      <!-- 结束 / 暂停态：重播圆环 -->
      <svg v-else-if="rt.status === 'ended'" class="ico" viewBox="0 0 24 24" width="1em" height="1em">
        <path d="M4.5 12a7.5 7.5 0 1 1 2.2 5.3" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" />
        <path d="M4 19v-4.2h4.2" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" />
      </svg>
      <!-- 默认 / 暂停 / 就绪：播放三角 -->
      <svg v-else class="ico" viewBox="0 0 24 24" width="1em" height="1em">
        <path d="M8 5.5v13a1 1 0 0 0 1.54.84l10-6.5a1 1 0 0 0 0-1.68l-10-6.5A1 1 0 0 0 8 5.5Z" fill="currentColor" />
      </svg>
    </span>
    <span v-if="label" class="aud-btn__text">{{ label }}</span>
    <span v-else-if="showStatus" class="aud-btn__text">{{ statusText }}</span>
    <slot />
  </button>
</template>
