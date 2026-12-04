<script setup lang="ts">
import { computed } from 'vue'
import {
  sceneMetrics,
  deterministicNoiseDots,
  labelOf,
  type Combo,
} from '../lib/exposure'

const props = defineProps<{
  combo: Combo
  baselineExposure: number
}>()

const metrics = computed(() => sceneMetrics(props.combo, props.baselineExposure))
const seedKey = computed(() => `${props.combo.shutter}|${props.combo.aperture}|${props.combo.iso}`)
const dots = computed(() => deterministicNoiseDots(seedKey.value, 70))

// 运动物体（小车）横向拖影长度
const blurWidth = computed(() => 6 + metrics.value.motionBlur * 90)
const carX = computed(() => 150)
const ghostOffset = computed(() => metrics.value.motionBlur * 34)

const fgStd = computed(() => metrics.value.foregroundBlur * 7)
const bgStd = computed(() => metrics.value.backgroundBlur * 9)

const overlay = computed(() => `rgba(255,255,255,${(metrics.value.brightness - 1) * 0.9})`)
const darken = computed(() => `rgba(0,0,0,${(1 - metrics.value.brightness) * 0.7})`)
const zebraOpacity = computed(() => metrics.value.clipping)
const noiseOpacity = computed(() => 0.15 + metrics.value.noise * 0.6)

const pct = (v: number) => `${Math.round(v * 100)}%`
</script>

<template>
  <div class="scene-wrap">
    <h4>场景示意（高亮只由当前组合算出）</h4>
    <svg viewBox="0 0 360 240" width="100%" role="img" aria-label="曝光效果示意">
      <defs>
        <linearGradient id="sky" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" :stop-color="metrics.brightness > 1 ? '#9fc4e8' : '#2a3b52'" />
          <stop offset="100%" stop-color="#1d2735" />
        </linearGradient>
        <pattern id="zebra" width="10" height="10" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
          <rect width="10" height="10" fill="rgba(255,255,255,0.0)" />
          <line x1="0" y1="0" x2="0" y2="10" stroke="rgba(255,255,255,0.85)" stroke-width="4" />
        </pattern>
        <filter :id="`fg-${seedKey}`">
          <feGaussianBlur :stdDeviation="fgStd" />
        </filter>
        <filter :id="`bg-${seedKey}`">
          <feGaussianBlur :stdDeviation="bgStd" />
        </filter>
      </defs>

      <!-- 背景块（远景建筑） -->
      <g :filter="`url(#bg-${seedKey})`">
        <rect x="20" y="70" width="55" height="110" rx="4" fill="#3d5a7a" />
        <rect x="90" y="50" width="45" height="130" rx="4" fill="#46688c" />
        <rect x="280" y="60" width="60" height="120" rx="4" fill="#3a5572" />
      </g>

      <!-- 地面 -->
      <rect x="0" y="180" width="360" height="60" fill="#243040" />
      <line x1="0" y1="180" x2="360" y2="180" stroke="#3a4a5e" stroke-width="2" />

      <!-- 前景块（近端植物） -->
      <g :filter="`url(#fg-${seedKey})`">
        <rect x="6" y="150" width="34" height="46" rx="6" fill="#2f6b4f" />
        <rect x="320" y="146" width="36" height="50" rx="6" fill="#357a58" />
      </g>

      <!-- 运动拖影（慢快门时的半透明残影） -->
      <rect
        v-if="ghostOffset > 2"
        :x="carX - ghostOffset - blurWidth / 2"
        y="132"
        :width="blurWidth"
        height="30"
        rx="8"
        fill="#f0a830"
        :opacity="0.25 * metrics.motionBlur"
      />

      <!-- 运动物体：小车 -->
      <g :transform="`translate(${carX}, 0)`">
        <rect x="-30" y="138" width="60" height="22" rx="7" fill="#f0a830" />
        <rect x="-18" y="126" width="36" height="16" rx="6" fill="#ffce54" />
        <circle cx="-18" cy="162" r="7" fill="#14171c" stroke="#94a0b2" stroke-width="2" />
        <circle cx="18" cy="162" r="7" fill="#14171c" stroke="#94a0b2" stroke-width="2" />
      </g>

      <!-- 动态模糊条：快门越慢越长 -->
      <rect
        :x="carX - 30 - blurWidth"
        y="146"
        :width="blurWidth"
        height="6"
        rx="3"
        fill="#ffffff"
        :opacity="0.15 + metrics.motionBlur * 0.45"
      />

      <!-- 高光斑马纹（过曝裁切） -->
      <rect
        x="0"
        y="0"
        width="360"
        height="240"
        fill="url(#zebra)"
        :opacity="zebraOpacity"
        pointer-events="none"
      />

      <!-- 整体明暗 -->
      <rect x="0" y="0" width="360" height="240" :fill="overlay" pointer-events="none" />
      <rect x="0" y="0" width="360" height="240" :fill="darken" pointer-events="none" />

      <!-- 确定性噪点（高 ISO） -->
      <g :opacity="noiseOpacity" pointer-events="none">
        <circle v-for="(d, i) in dots" :key="i" :cx="d.x" :cy="d.y" :r="d.r" fill="#ffffff" :opacity="d.o" />
      </g>
    </svg>

    <div class="scene-legend">
      <span>快门 <b>{{ labelOf('shutter', combo.shutter) }}</b> · 运动模糊 <b>{{ pct(metrics.motionBlur) }}</b></span>
      <span>光圈 <b>{{ labelOf('aperture', combo.aperture) }}</b> · 背景虚化 <b>{{ pct(metrics.backgroundBlur) }}</b></span>
      <span>ISO <b>{{ labelOf('iso', combo.iso) }}</b> · 噪点 <b>{{ pct(metrics.noise) }}</b></span>
      <span v-if="metrics.clipping > 0" style="color: var(--bad)">高光裁切 <b>{{ pct(metrics.clipping) }}</b></span>
    </div>
  </div>
</template>
