<script setup lang="ts">
import { computed } from 'vue'
import { BOX_PRESETS, CAPACITY_ML, ML_PER_CM, type BoxPreset } from '../physics/geometry'
import { lab, actions } from '../store/lab'

const cap = computed(() => CAPACITY_ML(lab.preset))
const active = computed(() => lab.preset)

/** 预设卡片里的比例小图（纯 SVG 几何） */
function miniGeom(p: BoxPreset): { x: number; y: number; w: number; h: number } {
  const VW = 72
  const VH = 34
  const scale = Math.min((VW - 14) / p.W, (VH - 8) / p.H)
  const w = p.W * scale
  const h = p.H * scale
  return { x: (VW - w) / 2, y: (VH - h) / 2 + 1, w, h }
}

function onPourInput(e: Event): void {
  actions.setPourDraft(Number((e.target as HTMLInputElement).value))
}
</script>

<template>
  <section class="card" aria-label="盒子与刻度设置">
    <div class="card-head">
      <h2 class="card-title"><span class="idx">1</span>选盒子与刻度 · 倒入指定体积</h2>
    </div>

    <div class="preset-grid">
      <button
        v-for="p in BOX_PRESETS"
        :key="p.id"
        class="preset-card"
        :class="{ active: lab.presetId === p.id }"
        @click="actions.selectPreset(p.id)"
      >
        <svg class="preset-mini" viewBox="0 0 72 34" aria-hidden="true">
          <rect
            :x="miniGeom(p).x"
            :y="miniGeom(p).y"
            :width="miniGeom(p).w"
            :height="miniGeom(p).h"
            rx="1.5"
            fill="#e0f2fe"
            stroke="#0369a1"
            stroke-width="1.4"
          />
          <line
            :x1="miniGeom(p).x"
            :y1="miniGeom(p).y + miniGeom(p).h * 0.5"
            :x2="miniGeom(p).x + miniGeom(p).w"
            :y2="miniGeom(p).y + miniGeom(p).h * 0.5"
            stroke="#0284c7"
            stroke-width="1.2"
            stroke-dasharray="3 2"
          />
        </svg>
        <div class="p-name">{{ p.name }}</div>
        <div class="p-dims">{{ p.dims }}</div>
        <div class="p-cap">容量 {{ CAPACITY_ML(p) }} mL · 主刻度 {{ p.major }} cm</div>
      </button>
    </div>

    <p class="card-hint" style="margin: 10px 2px 0; min-height: 34px">
      {{ active.blurb }} 壁面刻度按竖直标定：每 1 cm 高度 = <b class="num">{{ ML_PER_CM(active) }}</b> mL（宽 × 固定深度）。
    </p>

    <div class="pour-row">
      <label for="pour-number" style="font-weight: 800; font-size: 13.5px">倒入体积</label>
      <input
        id="pour-number"
        type="number"
        min="0"
        :max="cap"
        step="10"
        :value="lab.pourMl"
        @input="onPourInput"
      />
      <span class="num" style="font-weight: 800; color: var(--ink-3)">mL / 上限 {{ cap }}</span>
      <button class="btn btn-primary" @click="actions.pour()">💧 倒入并归零姿态</button>
    </div>
    <div class="pour-row">
      <input
        class="pour-slider"
        type="range"
        min="0"
        :max="cap"
        step="10"
        :value="lab.pourMl"
        aria-label="倒入体积滑块"
        @input="onPourInput"
      />
    </div>
    <div class="frac-row">
      <span class="card-hint" style="align-self: center">快捷：</span>
      <button class="chip-btn" @click="actions.quickPour(0.25)">1/4</button>
      <button class="chip-btn" @click="actions.quickPour(0.5)">1/2</button>
      <button class="chip-btn" @click="actions.quickPour(0.75)">3/4</button>
      <button class="chip-btn" @click="actions.quickPour(1)">注满</button>
    </div>
  </section>
</template>
