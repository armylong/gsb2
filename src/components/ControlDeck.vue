<script setup lang="ts">
import { computed } from 'vue'
import { useLayout } from '../composables/useLayout'
import { useStudio } from '../store/studio'
import { itemLabel, round1 } from '../core/geometry'
import type { ItemKind, RingBand, RingItem } from '../types'

const layout = useLayout()
const studio = useStudio()
const { state, displayRings, displayCircumference, circumference } = layout

const selectedRing = computed<RingBand | undefined>(() => {
  if (!state.selection) return undefined
  return displayRings.value.find((ring: RingBand) => ring.id === state.selection!.ringId)
})

const selectedItem = computed<RingItem | undefined>(() => {
  if (!state.selection || !selectedRing.value) return undefined
  return selectedRing.value.items.find((item: RingItem) => item.id === state.selection!.itemId)
})

const selectedSegments = computed(() => {
  if (!state.selection || !selectedRing.value || !selectedItem.value) return null
  const item = selectedItem.value
  const C = displayCircumference.value
  const ring = selectedRing.value
  const total = C + ring.overlap
  const raw0 = item.s
  const raw1 = item.s + item.w
  const clamped0 = Math.max(0, raw0)
  const clamped1 = Math.min(total, raw1)
  const under0 = clamped0
  const under1 = Math.min(clamped1, ring.overlap)
  const base0 = Math.max(clamped0, ring.overlap)
  const base1 = Math.min(clamped1, C)
  const flap0 = Math.max(clamped0, C)
  const flap1 = clamped1
  const out: { layer: 'base' | 'base-under' | 'flap'; s0: number; s1: number; note: string }[] = []
  if (under1 > under0) out.push({ layer: 'base-under', s0: under0, s1: under1, note: '纸头，被搭接层压住' })
  if (base1 > base0) out.push({ layer: 'base', s0: base0, s1: base1, note: '正常露出' })
  if (flap1 > flap0) out.push({ layer: 'flap', s0: flap0, s1: flap1, note: '纸尾搭接层，叠在纸头上' })
  return { item, ring, segments: out }
})

const pendingMode = computed(() => state.circMode)

function onCircumferenceInput(value: string): void {
  const n = Number(value)
  if (!Number.isFinite(n)) return
  studio.previewCircumference(Math.round(n))
}

function onModeChange(mode: 'keep' | 'spread'): void {
  studio.setPendingMode(mode)
}

function editGeometry(ringId: string, field: 'height' | 'overlap', value: string): void {
  const n = Number(value)
  if (!Number.isFinite(n)) return
  if (field === 'height') studio.editRing(ringId, { height: Math.max(12, Math.round(n)) })
  else studio.editRing(ringId, { overlap: Math.max(0, Math.round(n)) })
}

function onItemText(value: string): void {
  if (!selectedRing.value || !selectedItem.value) return
  studio.editItem(selectedRing.value.id, selectedItem.value.id, { text: value.slice(0, 18) })
}

function onItemNumber(field: 's' | 't' | 'w' | 'h', value: string): void {
  if (!selectedRing.value || !selectedItem.value) return
  const n = Number(value)
  if (!Number.isFinite(n)) return
  studio.editItem(selectedRing.value.id, selectedItem.value.id, { [field]: round1(n) } as Partial<RingItem>)
}

function onItemColor(value: string): void {
  if (!selectedRing.value || !selectedItem.value) return
  studio.editItem(selectedRing.value.id, selectedItem.value.id, { color: value })
}

function toggleArrowDir(): void {
  if (!selectedRing.value || !selectedItem.value) return
  studio.editItem(selectedRing.value.id, selectedItem.value.id, {
    dir: selectedItem.value.dir === -1 ? 1 : -1,
  })
}

function selectByRow(ringId: string, itemId: string): void {
  studio.select(ringId, itemId, 'list')
}

function findLabel(ringId: string, itemId: string): string {
  const ring = displayRings.value.find((r: RingBand) => r.id === ringId)
  const item = ring?.items.find((it: RingItem) => it.id === itemId)
  return item ? itemLabel(item) : itemId
}

const rows = computed(() => {
  if (!state.pending) return null
  return {
    entered: state.pending.report.entered,
    exited: state.pending.report.exited,
    clipped: state.pending.report.clipped,
  }
})

const activeRing = layout.activeRing

function setActive(ringId: string): void {
  studio.setActiveRing(ringId)
}

function selectSegment(layer: 'base' | 'base-under' | 'flap'): void {
  if (!selectedRing.value || !selectedItem.value) return
  studio.select(selectedRing.value.id, selectedItem.value.id, 'list', layer)
  studio.setLayerMode(layer === 'flap' ? 'flap' : layer === 'base-under' ? 'covered' : 'xray')
}

function addToRing(kind: ItemKind): void {
  studio.addItem(kind, activeRing.value?.id)
}

const kindsHint = computed(() => (state.pending ? '预览中：先应用或取消再改圈体尺寸' : ''))

/** 改周长失败时的兜底：回退到原值，避免预览和输入框打架 */
function onCircInput(value: string): void {
  const n = Number(value)
  if (!Number.isFinite(n) || n < 80 || n > 900) {
    studio.say('输入超出可改范围（80–900 mm），已忽略', 'warn')
    return
  }
  onCircumferenceInput(value)
}

const modeTip = computed(() => {
  if (!state.pending) return ''
  return state.pending.report.mode === 'keep'
    ? '保持原大小：图案的毫米尺寸和纸面位置不动，搭接区相对位置会变。'
    : '按比例移开：图案绕周向按新周长等比拉开，相对角度尽量保持。'
})

const previewActive = computed(() => Boolean(state.pending))
</script>

<template>
  <section class="deck">
    <div class="deck-scroll">
      <div class="block">
        <h3>纸圈尺寸</h3>
        <div class="ring-grid">
          <div v-for="ring in displayRings" :key="ring.id" class="ring-card" :class="{ active: ring.id === state.activeRingId }" @click="setActive(ring.id)">
            <div class="ring-card-head">
              <span class="ring-name">{{ ring.name }}</span>
              <span class="chip tiny-chip">搭接 {{ ring.overlap }} mm</span>
            </div>
            <label class="mini-field">
              高度
              <input
                type="number"
                min="12"
                max="140"
                :value="ring.height"
                @change="editGeometry(ring.id, 'height', ($event.target as HTMLInputElement).value)"
                @click.stop
              />
              mm
            </label>
            <label class="mini-field">
              搭接
              <input
                type="number"
                min="0"
                max="120"
                :value="ring.overlap"
                @change="editGeometry(ring.id, 'overlap', ($event.target as HTMLInputElement).value)"
                @click.stop
              />
              mm
            </label>
            <label v-if="displayRings.length > 1" class="mini-field">
              偏开
              <input
                type="number"
                step="1"
                :value="Math.round(ring.offset)"
                @change="studio.editRing(ring.id, { offset: round1(Number(($event.target as HTMLInputElement).value)) })"
                @click.stop
              />
              mm
            </label>
          </div>
        </div>
        <p v-if="kindsHint" class="muted tiny">{{ kindsHint }}</p>
      </div>

      <div class="block">
        <h3>筒周长与改版</h3>
        <div class="circ-row">
          <input
            class="circ-input"
            type="number"
            min="80"
            max="900"
            step="1"
            :value="displayCircumference"
            @change="onCircInput(($event.target as HTMLInputElement).value)"
          />
          <span class="muted tiny">mm</span>
          <input
            class="circ-range"
            type="range"
            min="120"
            max="720"
            step="1"
            :value="displayCircumference"
            @input="onCircInput(($event.target as HTMLInputElement).value)"
          />
        </div>
        <p v-if="modeTip" class="mode-tip">{{ modeTip }}</p>
        <div class="mode-row">
          <span class="field-label tight">改周长时</span>
          <label class="radio">
            <input
              type="radio"
              name="circ-mode"
              value="keep"
              :checked="pendingMode === 'keep'"
              @change="onModeChange('keep')"
            />
            保持原大小（位置不动）
          </label>
          <label class="radio">
            <input
              type="radio"
              name="circ-mode"
              value="spread"
              :checked="pendingMode === 'spread'"
              @change="onModeChange('spread')"
            />
            按比例沿周向移开
          </label>
        </div>

        <div v-if="previewActive && state.pending" class="preview">
          <div class="preview-head">
            <span class="chip warn">
              预览 {{ state.pending.oldC }} → {{ state.pending.newC }} mm
            </span>
            <span class="muted tiny">筒面虚影为改前位置</span>
          </div>
          <div class="preview-actions">
            <button class="icon-btn primary" @click="studio.applyPending()">应用改动</button>
            <button class="icon-btn" @click="studio.cancelPending()">取消</button>
          </div>
          <div v-if="rows" class="report">
            <div v-if="rows.entered.length" class="report-group">
              <span class="report-title in">进入搭接区</span>
              <button
                v-for="row in rows.entered"
                :key="`e-${row.itemId}`"
                class="report-row"
                @click="selectByRow(row.ringId, row.itemId)"
              >
                <span>{{ row.ringName }} · {{ findLabel(row.ringId, row.itemId) }}</span>
                <span class="num">{{ row.before.toFixed(0) }} → {{ row.after.toFixed(1) }} mm</span>
              </button>
            </div>
            <div v-if="rows.exited.length" class="report-group">
              <span class="report-title out">退出搭接区</span>
              <button
                v-for="row in rows.exited"
                :key="`x-${row.itemId}`"
                class="report-row"
                @click="selectByRow(row.ringId, row.itemId)"
              >
                <span>{{ row.ringName }} · {{ findLabel(row.ringId, row.itemId) }}</span>
                <span class="num">{{ row.before.toFixed(0) }} → {{ row.after.toFixed(1) }} mm</span>
              </button>
            </div>
            <div v-if="rows.clipped.length" class="report-group">
              <span class="report-title clip">被裁边切掉</span>
              <button
                v-for="row in rows.clipped"
                :key="`c-${row.itemId}`"
                class="report-row"
                @click="selectByRow(row.ringId, row.itemId)"
              >
                <span>{{ row.ringName }} · {{ findLabel(row.ringId, row.itemId) }}</span>
                <span class="num">{{ row.before.toFixed(1) }} → {{ row.after.toFixed(1) }} mm</span>
              </button>
            </div>
            <p v-if="!rows.entered.length && !rows.exited.length && !rows.clipped.length" class="muted tiny">
              这次改动没有图案进出搭接区。
            </p>
          </div>
        </div>
        <div v-else class="preview-hint muted tiny">
          当前周长 {{ state.circumference }} mm。改动后先看虚影预览，再决定应用或取消。
          <button v-if="state.lastUndo" class="inline-link" @click="studio.undoLast()">撤销上次改动</button>
        </div>
      </div>

      <div class="block">
        <h3>
          图案清单
          <span class="muted tiny">当前圈 {{ activeRing?.name }}</span>
        </h3>
        <div class="add-row">
          <button class="icon-btn" @click="addToRing('text')">＋短字</button>
          <button class="icon-btn" @click="addToRing('arrow')">＋箭头</button>
          <button class="icon-btn" @click="addToRing('block')">＋色块</button>
          <button
            v-if="selectedItem"
            class="icon-btn danger"
            @click="studio.removeItem(state.selection!.ringId, state.selection!.itemId)"
          >
            删除选中
          </button>
        </div>
        <div class="item-list">
          <button
            v-for="ring in displayRings"
            :key="`grp-${ring.id}`"
            class="item-row ring-sep"
            :class="{ selected: ring.id === state.activeRingId }"
            @click="setActive(ring.id)"
          >
            <span class="ring-tag">{{ ring.name }}</span>
            <span class="muted tiny">{{ ring.items.length }} 段</span>
          </button>
          <template v-for="ring in displayRings" :key="`items-${ring.id}`">
            <button
              v-for="item in ring.items"
              :key="item.id"
              class="item-row"
              :class="{ selected: state.selection?.itemId === item.id }"
              @click="selectByRow(ring.id, item.id)"
            >
              <span class="kind-dot" :style="{ background: item.color }" />
              <span class="item-label">{{ itemLabel(item) }}</span>
              <span class="muted tiny num">s {{ item.s.toFixed(0) }} · 宽 {{ item.w.toFixed(0) }}</span>
              <span
                v-if="(studio.overlapMap.value[item.id] ?? 0) > 0.05"
                class="flag"
                :class="{ hot: studio.enteredIds.value.has(item.id) }"
              >
                搭接 {{ (studio.overlapMap.value[item.id] ?? 0).toFixed(0) }}
              </span>
            </button>
          </template>
        </div>
      </div>

      <div v-if="selectedItem && selectedRing" class="block">
        <h3>选中图案</h3>
        <div class="edit-grid">
          <label v-if="selectedItem.kind === 'text'" class="mini-field wide">
            文字
            <input
              type="text"
              maxlength="18"
              :value="selectedItem.text"
              @input="onItemText(($event.target as HTMLInputElement).value)"
            />
          </label>
          <label class="mini-field">
            起点 s
            <input
              type="number"
              step="0.5"
              :value="selectedItem.s"
              @change="onItemNumber('s', ($event.target as HTMLInputElement).value)"
            />
          </label>
          <label class="mini-field">
            离底 t
            <input
              type="number"
              step="0.5"
              :value="selectedItem.t"
              @change="onItemNumber('t', ($event.target as HTMLInputElement).value)"
            />
          </label>
          <label class="mini-field">
            宽 w
            <input
              type="number"
              step="0.5"
              :value="selectedItem.w"
              @change="onItemNumber('w', ($event.target as HTMLInputElement).value)"
            />
          </label>
          <label class="mini-field">
            高 h
            <input
              type="number"
              step="0.5"
              :value="selectedItem.h"
              @change="onItemNumber('h', ($event.target as HTMLInputElement).value)"
            />
          </label>
          <label class="mini-field">
            颜色
            <input type="color" :value="selectedItem.color" @input="onItemColor(($event.target as HTMLInputElement).value)" />
          </label>
          <button v-if="selectedItem.kind === 'arrow'" class="icon-btn" @click="toggleArrowDir()">
            方向 {{ selectedItem.dir === -1 ? '←' : '→' }}
          </button>
        </div>

        <div v-if="selectedSegments" class="segments">
          <span class="field-label">在纸面上的分段</span>
          <p v-if="!selectedSegments.segments.length" class="muted tiny">整段落在裁边外，纸面上没有可印的部分。</p>
          <button
            v-for="seg in selectedSegments.segments"
            :key="`${seg.layer}-${seg.s0}`"
            class="segment-row"
            :class="{ on: state.selection?.layer === seg.layer }"
            @click="selectSegment(seg.layer)"
          >
            <span class="seg-layer">
              {{ seg.layer === 'base' ? '露出' : seg.layer === 'base-under' ? '被压' : '搭接层' }}
            </span>
            <span class="num">s {{ seg.s0.toFixed(1) }} – {{ seg.s1.toFixed(1) }} mm</span>
            <span class="muted tiny">{{ seg.note }}</span>
          </button>
          <div class="seg-actions">
            <button
              class="icon-btn"
              @click="studio.focusItem(selectedRing!.id, selectedItem!.id)"
            >
              转到筒面正对
            </button>
            <button class="icon-btn" @click="studio.setLayerMode('flap')">看搭接段</button>
            <button class="icon-btn" @click="studio.setLayerMode('normal')">看正常露出</button>
          </div>
          <p class="muted tiny">
            点盒上某一段会同时选中它在纸面同一件图案里的那一段；跨转动接缝时，纸尾的搭接层段和纸头的被压段会成对出现。
          </p>
        </div>
      </div>
    </div>
  </section>
</template>

<style scoped>
.deck {
  border-top: 1px solid #d8cfba;
  background: rgba(250, 247, 238, 0.7);
  min-height: 0;
  display: flex;
}

.deck-scroll {
  display: flex;
  gap: 12px;
  padding: 10px 14px 14px;
  overflow: auto;
  align-items: stretch;
  width: 100%;
}

.block {
  min-width: 232px;
  max-width: 340px;
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 8px 10px;
  border: 1px solid #d8cfba;
  border-radius: 10px;
  background: #fdfbf5;
  flex: 0 0 auto;
}

.block h3 {
  margin: 0;
  font-size: 12px;
  letter-spacing: 0.06em;
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  gap: 8px;
}

.tiny {
  font-size: 10.5px;
  line-height: 1.5;
  margin: 0;
}

.ring-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(134px, 1fr));
  gap: 6px;
}

.ring-card {
  border: 1px solid #ddd3bd;
  border-radius: 8px;
  padding: 5px 7px;
  background: #faf6ec;
  cursor: pointer;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.ring-card.active {
  border-color: #b3491f;
  box-shadow: 0 0 0 1px rgba(179, 73, 31, 0.2) inset;
}

.ring-card-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
}

.ring-name {
  font-size: 12px;
  font-weight: 600;
}

.tiny-chip {
  font-size: 10px;
  padding: 1px 6px;
}

.mini-field {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 11px;
  color: var(--ink-soft);
  white-space: nowrap;
}

.mini-field input[type='number'] {
  width: 56px;
  height: 24px;
  border: 1px solid #cec3ad;
  border-radius: 5px;
  padding: 0 5px;
  background: #fffdf7;
  font-variant-numeric: tabular-nums;
}

.mini-field input[type='text'] {
  flex: 1;
  height: 26px;
  border: 1px solid #cec3ad;
  border-radius: 5px;
  padding: 0 6px;
  background: #fffdf7;
}

.mini-field.wide {
  grid-column: 1 / -1;
}

.mini-field input[type='color'] {
  width: 34px;
  height: 24px;
  border: 1px solid #cec3ad;
  border-radius: 5px;
  background: #fffdf7;
  padding: 1px;
}

.circ-row {
  display: flex;
  align-items: center;
  gap: 6px;
}

.circ-input {
  width: 68px;
  height: 28px;
  border: 1px solid #cec3ad;
  border-radius: 5px;
  padding: 0 6px;
  background: #fffdf7;
  font-variant-numeric: tabular-nums;
}

.circ-range {
  flex: 1;
  min-width: 80px;
  accent-color: var(--accent);
}

.mode-tip {
  font-size: 10.5px;
  color: #7d735e;
  margin: 0;
  line-height: 1.5;
}

.mode-row {
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.field-label.tight {
  margin-bottom: 0;
}

.radio {
  display: flex;
  align-items: center;
  gap: 5px;
  font-size: 11.5px;
  color: var(--ink-soft);
}

.preview {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 8px;
  border-radius: 8px;
  background: #f6efe2;
  border: 1px solid #e3d7bf;
}

.preview-head {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.preview-actions {
  display: flex;
  gap: 6px;
}

.icon-btn.primary {
  background: var(--accent);
  border-color: var(--accent);
  color: #fffdf7;
}

.icon-btn.danger {
  border-color: #c98a94;
  color: #8e2733;
  background: #fbebed;
}

.report {
  display: flex;
  flex-direction: column;
  gap: 4px;
  max-height: 160px;
  overflow: auto;
}

.report-group {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.report-title {
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.06em;
}

.report-title.in {
  color: #a34f07;
}

.report-title.out {
  color: #0e6e63;
}

.report-title.clip {
  color: #a3212f;
}

.report-row {
  display: flex;
  justify-content: space-between;
  gap: 8px;
  font-size: 11px;
  border: 1px solid #e0d6c1;
  background: #fffdf7;
  border-radius: 6px;
  padding: 3px 6px;
  text-align: left;
}

.report-row:hover {
  border-color: #b3491f;
}

.add-row {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
}

.item-list {
  display: flex;
  flex-direction: column;
  gap: 2px;
  max-height: 190px;
  overflow: auto;
}

.item-row {
  display: flex;
  align-items: center;
  gap: 7px;
  font-size: 11.5px;
  border: 1px solid transparent;
  background: transparent;
  border-radius: 6px;
  padding: 3px 5px;
  text-align: left;
}

.item-row:hover {
  background: #f4eddd;
}

.item-row.selected {
  border-color: #b3491f;
  background: #fdf1e7;
}

.item-row.ring-sep {
  font-weight: 600;
  color: var(--ink-soft);
  border-bottom: 1px dashed #ddd3bd;
  border-radius: 0;
}

.ring-tag {
  font-size: 11px;
  letter-spacing: 0.04em;
}

.kind-dot {
  width: 8px;
  height: 8px;
  border-radius: 2px;
  flex: 0 0 auto;
}

.item-label {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  max-width: 110px;
}

.flag {
  margin-left: auto;
  font-size: 10px;
  color: #8e2733;
  background: #f6e3e6;
  border: 1px solid #e0bcc2;
  border-radius: 99px;
  padding: 0 5px;
}

.flag.hot {
  color: #8a4d06;
  background: #fbe7cd;
  border-color: #e6b97a;
}

.edit-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 5px;
}

.segments {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding-top: 4px;
  border-top: 1px dashed #ddd3bd;
}

.segment-row {
  display: grid;
  grid-template-columns: 42px 1fr;
  gap: 2px 8px;
  text-align: left;
  border: 1px solid #e0d6c1;
  background: #fffdf7;
  border-radius: 6px;
  padding: 4px 6px;
  font-size: 11px;
}

.segment-row .muted {
  grid-column: 1 / -1;
  font-size: 10px;
}

.segment-row.on {
  border-color: #b3491f;
  background: #fdf1e7;
}

.seg-layer {
  font-weight: 700;
  color: #5b5342;
}

.seg-actions {
  display: flex;
  gap: 5px;
  flex-wrap: wrap;
}

.inline-link {
  border: 0;
  background: transparent;
  color: #2a5aa5;
  text-decoration: underline;
  padding: 0 2px;
  font-size: 10.5px;
}
</style>
