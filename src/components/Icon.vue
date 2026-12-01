<script setup lang="ts">
/** 极简线性图标集（stroke=currentColor） */
withDefaults(defineProps<{ name: string; size?: number }>(), { size: 16 })
</script>

<template>
  <svg
    :width="size"
    :height="size"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    stroke-width="2"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
    class="icon-svg"
  >
    <template v-if="name === 'check'"><path d="M20 6 9 17l-5-5" /></template>
    <template v-else-if="name === 'check-circle'"><circle cx="12" cy="12" r="9" /><path d="m8.5 12 2.5 2.5 4.5-5" /></template>
    <template v-else-if="name === 'alert'"><path d="M12 3 2.5 20h19L12 3Z" /><path d="M12 10v4" /><path d="M12 17.5h.01" /></template>
    <template v-else-if="name === 'info'"><circle cx="12" cy="12" r="9" /><path d="M12 11v5" /><path d="M12 7.5h.01" /></template>
    <template v-else-if="name === 'clock'"><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></template>
    <template v-else-if="name === 'undo'"><path d="M9 14 4 9l5-5" /><path d="M4 9h11a5 5 0 0 1 0 10h-4" /></template>
    <template v-else-if="name === 'plus'"><path d="M12 5v14M5 12h14" /></template>
    <template v-else-if="name === 'swap'"><path d="M7 4 3 8l4 4" /><path d="M3 8h13" /><path d="m17 20 4-4-4-4" /><path d="M21 16H8" /></template>
    <template v-else-if="name === 'download'"><path d="M12 3v12" /><path d="m7 11 5 5 5-5" /><path d="M4 21h16" /></template>
    <template v-else-if="name === 'close'"><path d="M18 6 6 18M6 6l12 12" /></template>
    <template v-else-if="name === 'chevron'"><path d="m6 9 6 6 6-6" /></template>
    <template v-else-if="name === 'signal'"><path d="M4 20v-4" /><path d="M9 20v-8" /><path d="M14 20V8" /><path d="M19 20V4" /></template>
    <template v-else-if="name === 'flag'"><path d="M5 21V4" /><path d="M5 4h12l-2.5 4L17 12H5" /></template>
    <template v-else-if="name === 'doc'"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8l-5-5Z" /><path d="M14 3v5h5" /><path d="M9 13h6M9 17h6" /></template>
    <template v-else-if="name === 'reset'"><path d="M3 12a9 9 0 1 0 3-6.7" /><path d="M3 4v5h5" /></template>
    <template v-else-if="name === 'eye'"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z" /><circle cx="12" cy="12" r="3" /></template>
    <template v-else-if="name === 'ban'"><circle cx="12" cy="12" r="9" /><path d="m5.5 5.5 13 13" /></template>
    <template v-else-if="name === 'list'"><path d="M8 6h13M8 12h13M8 18h13" /><path d="M3 6h.01M3 12h.01M3 18h.01" /></template>
  </svg>
</template>

<style scoped>
.icon-svg { display: inline-block; vertical-align: -3px; flex: none; }
</style>
