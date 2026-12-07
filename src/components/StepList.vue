<script setup lang="ts">
import { computed } from 'vue'
import type { Frame, PatternDef, Step } from '../types'
import { PALETTE } from '../domain/colors'
import { frameAt, reorderStep, removeStep, setPreview, state } from '../store'
import PatternSvg from './PatternSvg.vue'

const props = defineProps<{
  pattern: PatternDef
  steps: Step[]
  frames: Frame[]
  selectedIds: string[]
  previewStepIndex: number | null
}>()

function stepTitle(step: Step): string {
  const nos = step.regionIds
    .map((id) => props.pattern.regions.find((r) => r.id === id)?.no)
    .filter((n): n is number => typeof n === 'number')
    .sort((a, b) => a - b)
  if (step.type === 'wax') return `盖蜡 · ${nos.length} 区`
  if (step.type === 'unwax') return `去蜡 · ${nos.length} 区`
  return `浸染 · ${PALETTE[step.dye ?? 'white'].name}缸（全布）`
}

function stepDetail(step: Step): string {
  const nos = step.regionIds
    .map((id) => props.pattern.regions.find((r) => r.id === id)?.no)
    .filter((n): n is number => typeof n === 'number')
    .sort((a, b) => a - b)
  if (step.type === 'dye') return '只改变露着的区域'
  return nos.length <= 12 ? `编号 ${nos.join('、')}` : `编号 ${nos.slice(0, 12).join('、')} 等 ${nos.length} 区`
}

const initialFrame = computed(() => props.frames[0])

function previewAt(i: number | null) {
  setPreview(state.previewStepIndex === i ? null : i)
}

function move(i: number, dir: -1 | 1) {
  reorderStep(i, i + dir)
}
</script>

<template>
  <section class="step-list">
    <h3>
      工序记录
      <span class="step-count">共 {{ steps.length }} 步</span>
    </h3>

    <div class="step-scroll">
      <div
        :class="['step-card', { active: previewStepIndex === -1 }]"
        @click="previewAt(-1)"
      >
        <div class="thumb">
          <PatternSvg :pattern="pattern" :frame="initialFrame" :show-labels="true" :selected-ids="selectedIds" />
        </div>
        <div class="step-meta">
          <strong>初始布底</strong>
          <span>{{ PALETTE[pattern.baseColor].name }}布 · 未盖蜡</span>
        </div>
      </div>

      <div
        v-for="(step, i) in steps"
        :key="step.id"
        :class="['step-card', { active: previewStepIndex === i }]"
        @click="previewAt(i)"
      >
        <div class="step-index">{{ i + 1 }}</div>
        <div class="thumb">
          <PatternSvg
            :pattern="pattern"
            :frame="frameAt(frames, i)"
            :show-labels="true"
            :selected-ids="selectedIds"
          />
        </div>
        <div class="step-meta">
          <strong :class="['step-type', step.type]">{{ stepTitle(step) }}</strong>
          <span>{{ stepDetail(step) }}</span>
        </div>
        <div class="step-ops" @click.stop>
          <button type="button" class="mini" :disabled="i === 0" title="挪到前一步" @click="move(i, -1)">↑</button>
          <button type="button" class="mini" :disabled="i === steps.length - 1" title="挪到后一步" @click="move(i, 1)">↓</button>
          <button type="button" class="mini danger" title="删除该步" @click="removeStep(step.id)">✕</button>
        </div>
      </div>

      <p v-if="!steps.length" class="empty-tip">还没有工序。先在左边选区域，再点「盖蜡 / 去蜡」；或直接选染料「全布浸染」。</p>
    </div>
  </section>
</template>

<style scoped>
.step-list {
  display: flex;
  flex-direction: column;
  min-height: 0;
}
h3 {
  margin: 0 0 8px;
  font-size: 15px;
  display: flex;
  align-items: baseline;
  gap: 8px;
}
.step-count {
  font-size: 12px;
  font-weight: 400;
  color: #8a8175;
}
.step-scroll {
  display: flex;
  flex-direction: column;
  gap: 8px;
  overflow-y: auto;
  max-height: 56vh;
  padding-right: 4px;
}
.step-card {
  position: relative;
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px;
  border: 1.5px solid #e2dccd;
  border-radius: 8px;
  background: #fffdf7;
  cursor: pointer;
}
.step-card.active {
  border-color: #0b6bcb;
  background: #eef5fc;
}
.step-index {
  position: absolute;
  top: 4px;
  left: 6px;
  font-size: 11px;
  font-weight: 700;
  color: #0b6bcb;
}
.thumb {
  width: 84px;
  height: 84px;
  flex: 0 0 84px;
}
.step-meta {
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
}
.step-meta strong {
  font-size: 13px;
}
.step-meta span {
  font-size: 11.5px;
  color: #6f675c;
  line-height: 1.4;
}
.step-type.wax {
  color: #5a4a2f;
}
.step-type.unwax {
  color: #0b6bcb;
}
.step-type.dye {
  color: #a03328;
}
.step-ops {
  margin-left: auto;
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.mini {
  min-width: 30px;
  padding: 2px 6px;
  font-size: 12px;
}
.mini:disabled {
  opacity: 0.35;
  cursor: not-allowed;
}
.mini.danger {
  color: #a03328;
}
.empty-tip {
  font-size: 12.5px;
  color: #8a8175;
  background: #f7f3ea;
  border-radius: 8px;
  padding: 12px;
  line-height: 1.6;
}
</style>
