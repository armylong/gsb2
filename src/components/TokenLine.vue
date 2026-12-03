<script setup lang="ts">
import { computed } from 'vue'
import type { Token } from '../audio/types'

/** 卡拉 OK 式逐词 / 逐块标亮：activeIndex 由管理器虚拟时间轴给出 */
const props = defineProps<{ tokens: Token[]; activeIndex: number }>()

const currentText = computed(() => props.tokens[props.activeIndex]?.text ?? '')
</script>

<template>
  <p class="token-line" aria-hidden="true">
    <span
      v-for="(token, i) in tokens"
      :key="i"
      class="token"
      :class="{ 'is-active': i === activeIndex, 'is-past': i < activeIndex }"
    >{{ token.text }}</span>
  </p>
  <p class="sr-only" aria-live="polite" aria-atomic="true">{{ currentText }}</p>
</template>
