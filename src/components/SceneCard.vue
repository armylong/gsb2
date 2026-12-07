<script setup lang="ts">
import { lab, actions } from '../store/lab'
import BoxScene from './BoxScene.vue'
import { CORNER_NAMES } from '../physics/geometry'

function onAngleInput(e: Event): void {
  actions.setTheta(Number((e.target as HTMLInputElement).value))
}

function nudge(d: number): void {
  actions.rotateBy(d)
}
</script>

<template>
  <section class="card scene-card scene-sticky" aria-label="旋转实验视图">
    <div class="scene-toolbar">
      <div class="zoom-group" role="group" aria-label="视图缩放">
        <button class="icon-btn" title="缩小" @click="actions.zoomBy(1 / 1.15)">−</button>
        <span class="zoom-label num">{{ Math.round(lab.zoom * 100) }}%</span>
        <button class="icon-btn" title="放大" @click="actions.zoomBy(1.15)">+</button>
        <button class="icon-btn" title="重置缩放" @click="actions.setZoom(1)">⤢</button>
      </div>

      <div class="angle-readout" aria-live="polite">
        <span>倾角</span>
        <span class="angle-val num">{{ lab.theta >= 0 ? '+' : '' }}{{ lab.theta.toFixed(1) }}°</span>
      </div>

      <div class="seg" role="group" aria-label="密闭/开口切换">
        <button :class="{ active: lab.mode === 'sealed' }" @click="actions.setMode('sealed')">
          🔒 密闭盒
        </button>
        <button :class="{ active: lab.mode === 'open', 'mode-open': lab.mode === 'open' }" @click="actions.setMode('open')">
          🌊 开口盒
        </button>
      </div>
    </div>

    <div class="scene-wrap">
      <div class="scene-overlay-tag">
        <span class="overlay-pill" :class="lab.mode === 'open' ? 'pill-open' : 'pill-sealed'">
          {{ lab.mode === 'open' ? '开口状态（顶边为开口）' : '密闭状态（体积守恒）' }}
        </span>
        <span v-if="lab.scene.spillActive && lab.scene.spillCorner" class="overlay-pill pill-spill">
          溢流中 · 从{{ CORNER_NAMES[lab.scene.spillCorner] }}最低沿流失
        </span>
      </div>

      <BoxScene
        :preset="lab.preset"
        :theta="lab.theta"
        :V="lab.V"
        :mode="lab.mode"
        :zoom="lab.zoom"
        :selected-id="lab.selectedHitId"
        interactive
        @select-hit="actions.selectHit"
        @rotate-delta="actions.rotateBy"
        @drag-start="actions.demoPause()"
        @zoom="actions.setZoom"
      />
    </div>

    <div class="angle-slider-row">
      <span class="card-hint">−180°</span>
      <input
        type="range"
        min="-180"
        max="180"
        step="0.5"
        :value="lab.theta"
        aria-label="盒子倾斜角"
        @input="onAngleInput"
      />
      <span class="card-hint">+180°</span>
    </div>
    <div class="demo-controls" style="justify-content: center">
      <button class="btn btn-ghost btn-sm nudge-btn" @click="nudge(-5)">−5°</button>
      <button class="btn btn-ghost btn-sm nudge-btn" @click="nudge(-1)">−1°</button>
      <button class="btn btn-outline btn-sm" @click="actions.setTheta(0)">↺ 回正竖直</button>
      <button class="btn btn-ghost btn-sm nudge-btn" @click="nudge(1)">+1°</button>
      <button class="btn btn-ghost btn-sm nudge-btn" @click="nudge(5)">+5°</button>
    </div>
  </section>
</template>
