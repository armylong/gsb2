<script setup lang="ts">
import type { LegendItem } from '../data/course'

/**
 * 单个图例标记：图形类用内联 SVG（带演练降级钩子类），文字类用短文字芯片。
 * board 决定 data-probe 后缀，便于指标面板分别采集明/暗底板上的实测值。
 */
defineProps<{
  item: LegendItem
  board: 'light' | 'dark'
}>()
</script>

<template>
  <!-- 图形图例 -->
  <svg
    v-if="item.kind === '图形'"
    class="lm-svg"
    viewBox="0 0 24 24"
    aria-hidden="true"
    focusable="false"
  >
    <template v-if="item.mark === 'checked'">
      <rect
        class="lm-box lm-box--fill"
        x="3"
        y="3"
        width="18"
        height="18"
        rx="5"
        :data-probe="`${item.probe}-${board}`"
      />
      <path class="lm-tick" d="M8.5 12.6l2.6 2.6 4.6-5.6" />
    </template>

    <template v-else-if="item.mark === 'unchecked'">
      <rect
        class="lm-box"
        x="3.5"
        y="3.5"
        width="17"
        height="17"
        rx="5"
        :data-probe="`${item.probe}-${board}`"
      />
    </template>

    <template v-else-if="item.mark === 'disabled'">
      <rect
        class="lm-box lm-box--disabled"
        x="3.5"
        y="3.5"
        width="17"
        height="17"
        rx="5"
        :data-probe="`${item.probe}-${board}`"
      />
      <path class="lm-dash" d="M8 12h8" />
    </template>

    <template v-else-if="item.mark === 'focus'">
      <rect
        class="lm-ring"
        x="1.6"
        y="1.6"
        width="20.8"
        height="20.8"
        rx="6"
        :data-probe="`${item.probe}-${board}`"
      />
      <rect class="lm-box lm-box--focus-inner" x="7.2" y="7.2" width="9.6" height="9.6" rx="2.5" />
    </template>

    <template v-else-if="item.mark === 'current'">
      <path
        class="lm-play lm-fill-shape"
        d="M8 5.2v13.6L20 12 8 5.2Z"
        :data-probe="`${item.probe}-${board}`"
      />
    </template>

    <template v-else-if="item.mark === 'warning'">
      <path
        class="lm-triangle lm-fill-shape"
        d="M12 3.6 21.4 20H2.6L12 3.6Z"
        :data-probe="`${item.probe}-${board}`"
      />
      <path class="lm-exclaim" d="M12 9.5v4.2" />
      <path class="lm-exclaim" d="M12 17.1h.01" />
    </template>
  </svg>

  <!-- 短文字图例 -->
  <span
    v-else
    class="lm-text"
    :class="`lm-text--${item.mark.replace('text-', '')}`"
    :data-probe="`lm-text-${item.mark.replace('text-', '')}-${board}`"
  >
    {{ item.text }}
  </span>
</template>
