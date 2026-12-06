<script setup lang="ts">
import { computed } from 'vue'
import type { SealDef } from '../seals'

const props = withDefaults(
  defineProps<{
    seal: SealDef
    /** 印面边长 px */
    size?: number
    /** 旋转角度 */
    rotate?: number
    /** 印泥不透明度 */
    ink?: number
  }>(),
  { size: 64, rotate: 0, ink: 0.92 },
)

const styleVars = computed(() => ({
  width: `${props.size}px`,
  height: `${props.size}px`,
  color: props.seal.color,
  borderColor: props.seal.color,
  transform: `rotate(${props.rotate}deg)`,
  opacity: props.ink,
  '--seal-size': `${props.size}px`,
}))
</script>

<template>
  <span
    class="seal-mark"
    :class="[`seal-mark--${seal.shape}`, { 'seal-mark--two': seal.face.length > 1 }]"
    :style="styleVars"
    :data-seal-id="seal.id"
    :aria-label="`印章：${seal.name}`"
    role="img"
  >
    <span class="seal-mark__inner">
      <span class="seal-mark__face">{{ seal.face }}</span>
    </span>
  </span>
</template>

<style scoped>
.seal-mark {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  border-width: calc(var(--seal-size) * 0.055);
  border-style: solid;
  background: transparent;
  box-sizing: border-box;
  font-family: 'Songti SC', 'STSong', 'SimSun', 'Noto Serif SC', serif;
  font-weight: 900;
  line-height: 1;
}

.seal-mark--round {
  border-radius: 50%;
}

.seal-mark--square {
  border-radius: 12%;
}

.seal-mark__inner {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 100%;
  height: 100%;
  border: calc(var(--seal-size) * 0.022) solid currentColor;
  border-radius: inherit;
  padding: 8%;
  box-sizing: border-box;
}

.seal-mark--round .seal-mark__inner {
  border-radius: 50%;
}

.seal-mark__face {
  font-size: calc(var(--seal-size) * 0.52);
  letter-spacing: 0.02em;
  white-space: nowrap;
  transform: translateY(2%);
}

.seal-mark--two .seal-mark__face {
  font-size: calc(var(--seal-size) * 0.34);
  writing-mode: vertical-rl;
  letter-spacing: 0.06em;
}
</style>
