<script setup lang="ts">
/**
 * CollapsePanel —— 可访问的折叠区域。
 * - 标题是真正的 <button aria-expanded>，键盘 Enter/Space 可用；
 * - 内容用 grid 0fr/1fr 做高度过渡，并尊重 prefers-reduced-motion；
 * - open 由父级 v-model 控制，错误定位的 reveal 钩子直接把它设为 true。
 */
defineProps<{
  open: boolean
  title: string
  /** 标题右侧的计数/提示，如「3 条图注」 */
  meta?: string
  /** 区域 id 前缀，用于 aria-controls / aria-labelledby */
  panelId: string
}>()

const emit = defineEmits<{
  (e: 'update:open', value: boolean): void
}>()
</script>

<template>
  <section class="collapse" :class="{ 'is-open': open }">
    <h3 class="collapse__heading">
      <button
        type="button"
        class="collapse__trigger"
        :id="`${panelId}-trigger`"
        :aria-expanded="open"
        :aria-controls="panelId"
        @click="emit('update:open', !open)"
      >
        <span class="collapse__chev" aria-hidden="true">▶</span>
        <span class="collapse__title">{{ title }}</span>
        <span v-if="meta" class="collapse__meta">{{ meta }}</span>
      </button>
    </h3>
    <div
      :id="panelId"
      class="collapse__region"
      role="region"
      :aria-labelledby="`${panelId}-trigger`"
    >
      <div class="collapse__inner">
        <div class="collapse__content">
          <slot />
        </div>
      </div>
    </div>
  </section>
</template>
