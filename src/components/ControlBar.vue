<script setup lang="ts">
import { ui } from '../stores/ui'

const WIDTH_PRESETS = [360, 720, 960]

function jumpTo(id: string): void {
  document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' })
}

function fitWindow(): void {
  // 减去侧栏（宽屏 360 + 间距）与舞台内边距，给出一个“接近全宽”的值
  const reserved = window.innerWidth > 1080 ? 430 : 48
  ui.draftWidth = Math.max(320, Math.min(1180, window.innerWidth - reserved))
}
</script>

<template>
  <div class="control-bar" data-toolbar-chrome role="region" aria-label="演示控制">
    <div class="ctrl-width">
      <label for="draft-width">稿面宽度</label>
      <input
        id="draft-width"
        v-model.number="ui.draftWidth"
        class="width-slider"
        type="range"
        min="320"
        max="1180"
        step="10"
        :aria-valuetext="`${ui.draftWidth} 像素`"
      />
      <output class="width-value">{{ ui.draftWidth }}px</output>
      <div class="preset-row" role="group" aria-label="宽度预设">
        <button
          v-for="w in WIDTH_PRESETS"
          :key="w"
          type="button"
          class="preset-btn"
          :class="{ active: ui.draftWidth === w }"
          @click="ui.draftWidth = w"
        >
          {{ w }}
        </button>
        <button type="button" class="preset-btn" @click="fitWindow">适应窗口</button>
      </div>
    </div>

    <div class="ctrl-actions">
      <button type="button" class="ctrl-btn" @click="jumpTo('sample-nested')">
        <span class="dot dot-a" aria-hidden="true" />跳到样例 A（两层滚动）
      </button>
      <button type="button" class="ctrl-btn" @click="jumpTo('sample-bottom')">
        <span class="dot dot-b" aria-hidden="true" />跳到样例 B（底部跨行）
      </button>
      <label class="debug-check">
        <input type="checkbox" v-model="ui.debugBounds" />
        <span>边界描边</span>
      </label>
    </div>
  </div>
</template>
