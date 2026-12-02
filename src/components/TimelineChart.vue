<script setup lang="ts">
import { computed } from 'vue'
import { state, act, displayEff } from '../store'
import { getSample } from '../samples'
import { ordFromISO, fmtMD, monthTicks, xPct, dayCenterPct, ordFromRatio } from '../date'
import { barGeom, contrastText } from '../viz'
import type { EffGroup } from '../analysis'
import type { FlowerGroup } from '../types'

const sample = computed(() => getSample(state.sampleId))
const sOrd = computed(() => ordFromISO(sample.value.season.start))
const eOrd = computed(() => ordFromISO(sample.value.season.end))
const dayCount = computed(() => eOrd.value - sOrd.value + 1)
const ticks = computed(() => monthTicks(sample.value.season.start, sample.value.season.end))
const cursorPct = computed(() => dayCenterPct(state.cursorOrd, sOrd.value, dayCount.value))

const planEff = computed<Map<string, EffGroup>>(() => new Map(displayEff('plan').map((e) => [e.group.id, e])))
const simEff = computed<Map<string, EffGroup>>(() => new Map(displayEff('sim').map((e) => [e.group.id, e])))

const compare = computed(() => state.mode === 'compare')
const cursorPctLabel = computed(() => fmtMD(state.cursorOrd))

function effFor(g: FlowerGroup, source: 'plan' | 'sim'): EffGroup | undefined {
  return (source === 'plan' ? planEff.value : simEff.value).get(g.id)
}

function singleEff(g: FlowerGroup): EffGroup {
  return effFor(g, state.mode === 'sim' ? 'sim' : 'plan') as EffGroup
}

function planStartLabel(g: FlowerGroup): string {
  const e = planEff.value.get(g.id)
  return e ? fmtMD(e.startOrd) : ''
}

function shiftOf(e: EffGroup, g: FlowerGroup): number {
  return e.startOrd - ordFromISO(g.start)
}

function barTitle(g: FlowerGroup, e: EffGroup): string {
  return `${g.name}（${g.variety}）\n${fmtMD(e.startOrd)} – ${fmtMD(e.endOrd - 1)}，共 ${g.duration} 天\n覆盖第 ${g.cellStart + 1}–${g.cellStart + g.cover} 格${
    g.fixed ? '｜固定组，不参与整体迟开' : ''
  }${e.offset !== 0 ? `｜品种偏移 ${e.offset > 0 ? '+' : ''}${e.offset} 天` : ''}`
}

function onTrackClick(e: MouseEvent): void {
  const el = e.currentTarget as HTMLElement
  const rect = el.getBoundingClientRect()
  const ratio = (e.clientX - rect.left) / rect.width
  act.setCursor(ordFromRatio(ratio, sOrd.value, dayCount.value))
}

function selectGroup(id: string): void {
  act.selectGroup(id)
  document.getElementById('editor-panel')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
}
</script>

<template>
  <section class="card">
    <div class="card-head">
      <h2 class="card-title">② 全季时间条</h2>
      <span class="card-sub">
        与俯视格子同一套日期坐标：跨月、只隔一天的交接在两处位置严格一致；点击轨道可移动日期游标
      </span>
      <span style="flex: 1"></span>
      <span class="badge badge-neutral">游标 {{ cursorPctLabel }}</span>
    </div>

    <div class="tl-scroll">
      <div class="tl-inner">
        <div class="tl-axis-row">
          <div class="tl-axis-corner">花组 ＼ 日期</div>
          <div class="tl-axis">
            <div
              v-for="(t, idx) in ticks"
              :key="`${t.year}-${t.month}`"
              class="month-tick"
              :style="{ left: `${xPct(t.ord, sOrd, dayCount)}%` }"
            >
              {{ idx === 0 ? `${t.year}年${t.label}` : t.label }}
            </div>
          </div>
        </div>

        <div v-for="g in state.draft.groups" :key="g.id" class="tl-row">
          <button
            type="button"
            class="tl-label"
            :class="{ selected: state.selectedGroupId === g.id }"
            @click="selectGroup(g.id)"
          >
            <span class="tl-name">
              <span class="dot" :style="{ background: g.color }"></span>
              <span style="overflow: hidden; text-overflow: ellipsis">{{ g.name }}</span>
              <span v-if="g.fixed" class="lock-tag">🔒固定</span>
            </span>
            <span class="tl-meta">
              第{{ g.cellStart + 1 }}–{{ g.cellStart + g.cover }}格 · {{ g.duration }}天 ·
              {{ planStartLabel(g) }}起
            </span>
          </button>

          <div
            class="tl-track"
            :class="{ compare }"
            @click="onTrackClick"
          >
            <div
              v-for="t in ticks"
              :key="`gl-${g.id}-${t.month}`"
              class="tl-gridline"
              :style="{ left: `${xPct(t.ord, sOrd, dayCount)}%` }"
            ></div>

            <!-- 单视图：一条 -->
            <div
              v-if="!compare"
              class="tl-bar single"
              :style="{
                ...barGeom(singleEff(g).startOrd, singleEff(g).endOrd, sOrd, dayCount),
                backgroundColor: g.color,
                color: contrastText(g.color),
              }"
              :title="barTitle(g, singleEff(g))"
              @click.stop="selectGroup(g.id)"
            >
              <span class="bar-text">{{ g.variety }}</span>
              <span
                v-if="shiftOf(singleEff(g), g) !== 0"
                class="bar-delta"
                :style="{ color: contrastText(g.color) }"
              >
                {{ shiftOf(singleEff(g), g) > 0 ? '+' : '' }}{{ shiftOf(singleEff(g), g) }}天
              </span>
            </div>

            <!-- 对比：上条=当前试法，下条=迟开模拟 -->
            <template v-else>
              <div
                class="tl-bar plan"
                :style="{
                  ...barGeom(planEff.get(g.id)!.startOrd, planEff.get(g.id)!.endOrd, sOrd, dayCount),
                  backgroundColor: g.color,
                  color: contrastText(g.color),
                }"
                :title="barTitle(g, planEff.get(g.id)!)"
                @click.stop="selectGroup(g.id)"
              >
                <span class="bar-text">{{ g.variety }} · 计划</span>
                <span
                  v-if="shiftOf(planEff.get(g.id)!, g) !== 0"
                  class="bar-delta"
                  :style="{ color: contrastText(g.color) }"
                >
                  预览{{ shiftOf(planEff.get(g.id)!, g) > 0 ? '+' : '' }}{{ shiftOf(planEff.get(g.id)!, g) }}
                </span>
              </div>
              <div
                class="tl-bar sim"
                :style="{
                  ...barGeom(simEff.get(g.id)!.startOrd, simEff.get(g.id)!.endOrd, sOrd, dayCount),
                  backgroundColor: g.color,
                  color: contrastText(g.color),
                }"
                :title="barTitle(g, simEff.get(g.id)!)"
                @click.stop="selectGroup(g.id)"
              >
                <span class="bar-text">{{ g.variety }} · 迟开</span>
                <span
                  v-if="shiftOf(simEff.get(g.id)!, g) !== 0"
                  class="bar-delta"
                  :style="{ color: contrastText(g.color) }"
                >
                  {{ shiftOf(simEff.get(g.id)!, g) > 0 ? '+' : '' }}{{ shiftOf(simEff.get(g.id)!, g) }}天
                </span>
              </div>
            </template>

            <div class="tl-cursor" :style="{ left: `${cursorPct}%` }"></div>
          </div>
        </div>
      </div>
    </div>

    <div class="tl-legend">
      <span class="legend-item"><span class="swatch" :style="{ background: 'var(--green)' }"></span>当前试法花期条（实色）</span>
      <span class="legend-item"><span class="swatch striped" style="background-color: #8a8577"></span>迟开模拟（斜纹虚边，位置按品种偏移）</span>
      <span class="legend-item"><span class="swatch" style="background: var(--ink); opacity: .5"></span>日期游标（与俯视图联动）</span>
      <span class="legend-item" style="color: var(--muted)">提示：点时间条可在右侧编辑该组</span>
    </div>
  </section>
</template>
