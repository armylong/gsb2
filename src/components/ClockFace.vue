<script setup lang="ts">
import { computed } from 'vue'
import { formatOffset, getOffsetMinutes, pad2, weekdayUtc, weekdayZh, zonedParts } from '../lib/time'

const props = defineProps<{
  utcMs: number
  zone: string
  label: string
  utcFace?: boolean
}>()

const parts = computed(() => zonedParts(props.utcMs, props.zone))
const timeText = computed(
  () => `${pad2(parts.value.hour)}:${pad2(parts.value.minute)}:${pad2(parts.value.second)}`,
)
const dateText = computed(() => {
  const p = parts.value
  const wd = props.zone === 'UTC' ? weekdayUtc(props.utcMs) : weekdayZh(props.utcMs, props.zone)
  return `${p.year}-${pad2(p.month)}-${pad2(p.day)} ${wd}`
})
const zoneText = computed(() => {
  if (props.zone === 'UTC') return 'UTC · 统一时间'
  const off = getOffsetMinutes(props.utcMs, props.zone)
  return `${parts.value.abbr} · ${formatOffset(off)}`
})
</script>

<template>
  <div class="clock-face" :class="{ 'cf-utc': utcFace }">
    <div class="cf-label">{{ label }}</div>
    <div class="cf-time mono">{{ timeText }}</div>
    <div class="cf-date">{{ dateText }}</div>
    <div class="cf-zone" :title="zone">{{ zoneText }}</div>
  </div>
</template>
