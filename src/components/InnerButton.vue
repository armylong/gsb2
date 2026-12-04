<script setup lang="ts">
import { inject, ref } from 'vue'
import { useLayer } from '../useLayer'
import type { PanelStore } from '../panelStore'

// 独立组件：从注入里拿到所属示例的 store，自己管理「组件外壳」和「内部控件」两层
const store = inject<PanelStore>('panelStore')!

const shellEl = ref<HTMLElement | null>(null)
const btnEl = ref<HTMLElement | null>(null)
useLayer(shellEl, 'shell', '组件卡片', store)
useLayer(btnEl, 'control', '组件卡片', store)
</script>

<template>
  <div class="inner-shell" ref="shellEl" data-layer="shell">
    <span class="tag">独立组件</span>
    <button type="button" ref="btnEl" data-layer="control">收藏 ★</button>
  </div>
</template>
