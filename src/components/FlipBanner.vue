<script setup lang="ts">
import type { FlipAxis } from '../lib/imposition'

defineProps<{ axis: FlipAxis }>()
</script>

<template>
  <div class="flip-banner" role="note">
    <!-- 竖翻:沿长边(横向折线)上下翻 -->
    <svg v-if="axis === 'vertical'" width="30" height="30" viewBox="0 0 32 32" fill="none" aria-hidden="true">
      <path d="M6 20 Q16 8 26 20" stroke="#92400e" stroke-width="2.4" stroke-linecap="round" />
      <path d="M26 20 l-5 -1 l2 5 z" fill="#92400e" />
    </svg>
    <!-- 横翻:沿短边(竖向折线)左右翻 -->
    <svg v-else width="30" height="30" viewBox="0 0 32 32" fill="none" aria-hidden="true">
      <path d="M12 4 Q26 16 12 28" stroke="#92400e" stroke-width="2.4" stroke-linecap="round" />
      <path d="M12 28 l1 -5 l-5 -2 z" fill="#92400e" />
    </svg>
    <span v-if="axis === 'vertical'">
      看背面:沿长边将纸<strong>上下翻</strong>(顶边翻到底边),背面页头仍朝上
    </span>
    <span v-else>
      看背面:沿短边将纸<strong>左右翻</strong>(左边翻到右边),背面页头朝下(已旋转 180° 标注)
    </span>
  </div>
</template>
