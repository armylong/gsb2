<script setup lang="ts">
/**
 * 统一 SVG 图形集。
 * - 描边类路径使用 currentColor（stroke 图标）
 * - 可被“关闭图标填充”演练降级的实心形状带 .g-fill-shape 类，
 *   由 app.css 在 .drill-no-icon-fill 下改为 fill:none + stroke。
 */
export type GlyphName =
  | 'check'
  | 'minus'
  | 'alert'
  | 'play'
  | 'lock'
  | 'chevron-right'
  | 'reset'
  | 'contrast'
  | 'eye'
  | 'keyboard'
  | 'book'
  | 'gauge'
  | 'code'
  | 'external'
  | 'clipboard'

withDefaults(
  defineProps<{
    name: GlyphName
    strokeWidth?: number
  }>(),
  { strokeWidth: 2.2 },
)
</script>

<template>
  <svg
    class="glyph"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    :stroke-width="strokeWidth"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
    focusable="false"
  >
    <template v-if="name === 'check'">
      <path class="g-stroke" d="M20 6 9 17l-5-5" />
    </template>
    <template v-else-if="name === 'minus'">
      <path class="g-stroke" d="M5 12h14" />
    </template>
    <template v-else-if="name === 'alert'">
      <path
        class="g-fill-shape"
        d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z"
      />
      <path class="g-stroke g-exclaim" d="M12 9v4" />
      <path class="g-stroke g-exclaim" d="M12 17h.01" />
    </template>
    <template v-else-if="name === 'play'">
      <path class="g-fill-shape g-play" d="M8 5.5v13l11-6.5-11-6.5Z" />
    </template>
    <template v-else-if="name === 'lock'">
      <rect class="g-fill-shape" x="4.5" y="10.5" width="15" height="10" rx="2.5" />
      <path class="g-stroke" d="M8 10.5V8a4 4 0 0 1 8 0v2.5" />
    </template>
    <template v-else-if="name === 'chevron-right'">
      <path class="g-stroke" d="m9 6 6 6-6 6" />
    </template>
    <template v-else-if="name === 'reset'">
      <path class="g-stroke" d="M3 12a9 9 0 1 0 2.6-6.4" />
      <path class="g-stroke" d="M3 4v5h5" />
    </template>
    <template v-else-if="name === 'contrast'">
      <circle class="g-stroke" cx="12" cy="12" r="9" />
      <path class="g-fill-shape" d="M12 3a9 9 0 0 0 0 18Z" />
    </template>
    <template v-else-if="name === 'eye'">
      <path class="g-stroke" d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z" />
      <circle class="g-stroke" cx="12" cy="12" r="3" />
    </template>
    <template v-else-if="name === 'keyboard'">
      <rect class="g-stroke" x="2.5" y="6" width="19" height="12" rx="2" />
      <path class="g-stroke" d="M6 10h.01M10 10h.01M14 10h.01M18 10h.01M7 14h10" />
    </template>
    <template v-else-if="name === 'book'">
      <path class="g-stroke" d="M4 5.5A2.5 2.5 0 0 1 6.5 3H20v15H6.5A2.5 2.5 0 0 0 4 20.5Z" />
      <path class="g-stroke" d="M4 20.5A2.5 2.5 0 0 1 6.5 18H20v3H6.5A2.5 2.5 0 0 1 4 18.5" />
    </template>
    <template v-else-if="name === 'gauge'">
      <path class="g-stroke" d="M12 14l4-4" />
      <path class="g-stroke" d="M4 18a9 9 0 1 1 16 0" />
    </template>
    <template v-else-if="name === 'code'">
      <path class="g-stroke" d="m8 8-4 4 4 4" />
      <path class="g-stroke" d="m16 8 4 4-4 4" />
      <path class="g-stroke" d="m13.5 5-3 14" />
    </template>
    <template v-else-if="name === 'external'">
      <path class="g-stroke" d="M14 4h6v6" />
      <path class="g-stroke" d="M20 4 10 14" />
      <path class="g-stroke" d="M19 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1h5" />
    </template>
    <template v-else-if="name === 'clipboard'">
      <rect class="g-stroke" x="5" y="4" width="14" height="17" rx="2" />
      <path class="g-stroke" d="M9 4a3 3 0 0 1 6 0" />
      <path class="g-stroke" d="M9 11h6M9 15h4" />
    </template>
  </svg>
</template>

<style>
/* 图形基础样式放在全局 app.css；这里仅保证 SVG 不被外部尺寸压扁 */
.glyph {
  width: 1em;
  height: 1em;
  flex: none;
  display: inline-block;
  vertical-align: -0.12em;
}
</style>
