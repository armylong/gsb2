<script setup lang="ts">
import { computed } from 'vue'
import { state, focusMeasure, setActivePos } from '../core/store'
import { markColor } from '../core/validation'
import { frameShort, connectorShort } from '../core/format'
import type { Step, Transition } from '../core/types'

const labelOf = computed(() => {
  const map = new Map(state.measures.map((m) => [m.id, m.label]))
  return (id: string): string => map.get(id) ?? '?'
})

const steps = computed<Step[]>(() => state.expansion?.steps ?? [])

function colorOf(entry: Transition): string {
  return entry.markId ? markColor(state.marks, entry.markId) : '#b4452f'
}

function onChipClick(step: Step): void {
  setActivePos(step.pos)
  // 回到原谱：选中、滚动、闪烁该小节卡片。
  focusMeasure(step.measureId)
}

function isJump(t: Transition): boolean {
  return t.kind === 'repeat-jump' || t.kind === 'volta-jump' || t.kind === 'volta-skip'
}

function onChipKeydown(e: KeyboardEvent, step: Step): void {
  if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault()
    onChipClick(step)
  }
}
</script>

<template>
  <section class="panel expansion-panel" aria-labelledby="expansion-title">
    <header class="panel-head">
      <div>
        <h2 id="expansion-title">
          <span class="section-no">2</span>展开的演奏顺序
          <span class="head-count" v-if="state.expansion">共 {{ steps.length }} 个位置</span>
          <span v-if="state.configInvalid" class="stale-tag">当前记号有误 · 显示上次有效展开</span>
        </h2>
        <p class="panel-hint">
          同一个小节每读一次就有一张独立位置卡；点任意位置卡，回到上方原谱对应的小节并列出它的全部出现位置。
          彩色连接符就是跳转 / 跳过，悬停可看完整原因。
        </p>
      </div>
      <div class="legend">
        <span class="legend-item"><i class="lg-dot" style="background:#9a8a68"></i>顺读</span>
        <span class="legend-item"><i class="lg-pill lg-jump">↩ 跳回</i></span>
        <span class="legend-item"><i class="lg-pill lg-skip">⤳ 跳过结尾</i></span>
      </div>
    </header>

    <div v-if="steps.length" class="seq-wrap">
      <template v-for="step in steps" :key="step.pos">
        <!-- 进入本位置的边 -->
        <span
          v-if="step.pos > 1"
          class="conn"
          :class="{
            'conn-linear': step.entry.kind === 'linear',
            'conn-jump': isJump(step.entry),
            'conn-skip': step.entry.kind === 'volta-skip',
          }"
          :style="isJump(step.entry) ? { color: colorOf(step.entry), borderColor: colorOf(step.entry) + '66', background: colorOf(step.entry) + '14' } : {}"
          :title="step.entry.text"
          :aria-label="step.entry.text"
        >
          {{ connectorShort(step.entry, labelOf) }}
        </span>

        <button
          type="button"
          class="seq-chip"
          :class="{
            'is-active': state.activePos === step.pos,
            'is-measure-selected': state.selectedMeasureId === step.measureId,
            'is-mark-related': state.selectedMarkId && step.frames.some((f) => f.markId === state.selectedMarkId),
            'chip-jump-target': step.entry.kind === 'repeat-jump' || step.entry.kind === 'volta-jump',
            'chip-skip-target': step.entry.kind === 'volta-skip',
          }"
          :title="`位置 #${step.pos}：原谱第 ${step.label} 小节。${step.entry.text}`"
          :aria-current="state.activePos === step.pos ? 'step' : undefined"
          @click="onChipClick(step)"
          @keydown="onChipKeydown($event, step)"
        >
          <span class="chip-pos">#{{ step.pos }}</span>
          <span class="chip-label">{{ step.label }}</span>
          <span class="chip-ctx">
            <span v-for="(f, fi) in step.frames" :key="`${f.markId}-${fi}`" class="chip-frame">
              {{ frameShort(f) }}
            </span>
            <span v-if="step.frames.length === 0" class="chip-frame chip-frame-plain">顺读</span>
          </span>
        </button>
      </template>
    </div>

    <div v-else class="empty-expansion">
      当前没有可展开的有效配置，请先在下方添加或修正反复记号。
    </div>
  </section>
</template>

<style scoped>
.expansion-panel {
  padding: 18px 20px 20px;
}
.panel-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
  margin-bottom: 14px;
  flex-wrap: wrap;
}
.panel-head h2 {
  display: flex;
  align-items: center;
  gap: 10px;
  font-size: 18px;
  margin: 0 0 4px;
  flex-wrap: wrap;
}
.section-no {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  border-radius: 50%;
  background: var(--accent);
  color: #fff8f0;
  font-size: 14px;
  font-weight: 800;
  flex: none;
}
.head-count {
  font-size: 12px;
  font-weight: 600;
  color: var(--muted);
  background: #f0e8d6;
  border-radius: 999px;
  padding: 2px 10px;
}
.stale-tag {
  font-size: 12px;
  font-weight: 700;
  color: #9a3412;
  background: #ffedd5;
  border: 1px solid #fdba74;
  border-radius: 999px;
  padding: 2px 10px;
}
.panel-hint {
  margin: 0;
  font-size: 12.5px;
  line-height: 1.6;
  color: var(--muted);
  max-width: 720px;
}
.legend {
  display: flex;
  gap: 12px;
  align-items: center;
  font-size: 11.5px;
  color: var(--muted);
  flex-wrap: wrap;
}
.legend-item {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}
.lg-dot {
  width: 9px;
  height: 9px;
  border-radius: 50%;
  display: inline-block;
}
.lg-pill {
  font-style: normal;
  border-radius: 999px;
  padding: 1px 8px;
  border: 1px solid;
  font-weight: 700;
}
.lg-jump { color: #b45309; border-color: #d6a05a; background: #fdf3e3; }
.lg-skip { color: #be123c; border-color: #e08aa0; background: #fdeef2; }

.seq-wrap {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 6px;
  padding: 14px 12px;
  background:
    linear-gradient(#f6f1e4, #f6f1e4) padding-box;
  border: 1px solid #e7ddc6;
  border-radius: 14px;
}

.conn {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  white-space: nowrap;
  font-size: 11px;
  font-weight: 700;
  border-radius: 999px;
  padding: 3px 8px;
  line-height: 1.3;
}
.conn-linear {
  color: #b0a384;
  background: transparent;
  font-size: 15px;
  padding: 0 2px;
}
.conn-jump,
.conn-skip {
  border: 1.5px solid;
  box-shadow: 0 1px 4px rgba(60, 45, 20, 0.08);
}

.seq-chip {
  position: relative;
  flex: none;
  width: 68px;
  min-height: 74px;
  padding: 5px 4px 6px;
  border-radius: 12px;
  border: 1.5px solid #d9cdb2;
  background: linear-gradient(180deg, #fffdf8, #faf4e6);
  box-shadow: 0 1px 2px rgba(74, 58, 32, 0.07);
  cursor: pointer;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 2px;
  transition: transform 0.12s ease, border-color 0.12s ease, box-shadow 0.12s ease;
}
.seq-chip:hover {
  transform: translateY(-2px);
  border-color: #c2ac80;
  box-shadow: 0 5px 12px rgba(74, 58, 32, 0.13);
}
.chip-pos {
  position: absolute;
  top: 3px;
  left: 6px;
  font-size: 9.5px;
  font-weight: 700;
  color: #b0a384;
}
.chip-label {
  font-family: var(--font-serif);
  font-size: 26px;
  font-weight: 800;
  color: #2f281c;
  line-height: 1.1;
  margin-top: 6px;
}
.chip-ctx {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 1px;
  width: 100%;
}
.chip-frame {
  font-size: 9px;
  line-height: 1.25;
  color: #7c6f52;
  background: #f0e8d4;
  border-radius: 4px;
  padding: 0 4px;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.chip-frame-plain {
  background: transparent;
  color: #b0a384;
}
.seq-chip.is-measure-selected {
  border-color: #1d4ed8;
  box-shadow: 0 0 0 3px rgba(29, 78, 216, 0.16);
}
.seq-chip.is-mark-related {
  outline: 2px dashed rgba(180, 69, 47, 0.55);
  outline-offset: 1px;
}
.seq-chip.is-active {
  border-color: var(--accent);
  background: linear-gradient(180deg, #fff4ef, #fde4da);
  box-shadow: 0 0 0 3px rgba(180, 69, 47, 0.2), 0 6px 16px rgba(180, 69, 47, 0.2);
  transform: translateY(-2px) scale(1.04);
  z-index: 2;
}
.seq-chip.is-active .chip-label {
  color: var(--accent);
}
.chip-jump-target {
  border-bottom-width: 3px;
}
.chip-skip-target {
  border-bottom-color: #be123c !important;
}
.empty-expansion {
  padding: 40px 20px;
  text-align: center;
  color: var(--muted);
  font-size: 14px;
  border: 1.5px dashed #d3c5a6;
  border-radius: 14px;
  background: #faf6ec;
}
</style>
