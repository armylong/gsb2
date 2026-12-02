<script setup lang="ts">
import { computed, ref } from 'vue'
import {
  state,
  selectedPlacement,
  selectedType,
  issuesOf,
  removePlacement,
  rotatePlacement,
  nudgePlacement,
  setTypeSize,
  autoFix,
  typeLabel,
  grainBadge,
  grainHint,
} from '../store'
import { allowedRotations, rotatedSize, formatMm, cutDirectionLabel } from '../geometry'

const placement = selectedPlacement
const type = selectedType
// 选中面板里的“所在板”以牌本身为准，不能用当前正在看的板
const board = computed(() =>
  placement.value ? state.boards.find((b) => b.id === placement.value!.boardId) ?? null : null,
)

const issues = computed(() => (placement.value ? issuesOf(placement.value) : []))
const sizeInput = ref<{ w: string; h: string } | null>(null)

const placedSize = computed(() => {
  if (!placement.value || !type.value) return null
  return rotatedSize(type.value.w, type.value.h, placement.value.rot)
})

const sameTypeCount = computed(() => {
  if (!type.value) return 0
  return state.placements.filter((p) => p.typeId === type.value!.id).length
})

function beginSizeEdit() {
  if (!type.value) return
  sizeInput.value = { w: String(type.value.w), h: String(type.value.h) }
}

function applySize() {
  if (!type.value || !sizeInput.value) return
  const w = Number(sizeInput.value.w)
  const h = Number(sizeInput.value.h)
  if (Number.isFinite(w) && Number.isFinite(h)) setTypeSize(type.value.id, w, h)
  sizeInput.value = null
}

function stepSize(dw: number, dh: number) {
  if (!type.value) return
  setTypeSize(type.value.id, type.value.w + dw, type.value.h + dh)
}
</script>

<template>
  <section class="panel">
    <h2>选中的牌</h2>
    <div v-if="!placement || !type" class="panel-empty">
      <p>拖一块牌，或从上方「+」放一块，再来调整。</p>
      <p class="panel-hint">拖动中的提示会直接显示在纸板上，放手前就能看到哪一段不合格。</p>
    </div>

    <template v-else>
      <div class="sel-head">
        <span class="swatch" :style="{ background: type.color }" />
        <div>
          <div class="sel-name">{{ typeLabel(type) }}</div>
          <div class="sel-meta">
            {{ type.w }} × {{ type.h }} mm · {{ grainBadge(type) }} · 同类 {{ sameTypeCount }} 块
          </div>
        </div>
      </div>

      <div class="kv">
        <div class="kv-row">
          <span>所在板</span>
          <strong>{{ board?.name ?? '—' }}</strong>
        </div>
        <div v-if="board?.derivedFrom" class="kv-row">
          <span>来源</span>
          <strong class="origin">
            由「{{ board.derivedFrom.boardName }}」{{ cutDirectionLabel(board.derivedFrom.direction) }}切出
            {{ formatMm(board.derivedFrom.thickness) }} mm
          </strong>
        </div>
        <div class="kv-row">
          <span>位置</span>
          <strong>{{ formatMm(placement.x) }}, {{ formatMm(placement.y) }} mm</strong>
        </div>
        <div class="kv-row">
          <span>方向</span>
          <strong>{{ placement.rot }}°</strong>
        </div>
        <div class="kv-row">
          <span>纹向限制</span>
          <strong>{{ grainHint(type.grain) }}</strong>
        </div>
        <div v-if="placedSize" class="kv-row">
          <span>占位</span>
          <strong>{{ formatMm(placedSize.w) }} × {{ formatMm(placedSize.h) }} mm</strong>
        </div>
      </div>

      <div class="issue-box" :class="issues.length ? 'bad' : 'good'" data-testid="selection-issues">
        <div v-if="!issues.length" class="issue-good">✓ 这一块合格</div>
        <ul v-else>
          <li v-for="(iss, i) in issues" :key="i">{{ iss.message }}</li>
        </ul>
      </div>

      <div class="btn-grid">
        <button
          class="btn"
          :disabled="allowedRotations(type.grain).length <= 1"
          :title="allowedRotations(type.grain).length <= 1 ? '纹向固定，不能旋转' : '旋转 90°（R）'"
          data-testid="rotate-btn"
          @click="rotatePlacement(placement.id)"
        >
          旋转 <kbd>R</kbd>
        </button>
        <button class="btn" data-testid="remove-btn" @click="removePlacement(placement.id)">取回</button>
        <button
          v-if="issues.length"
          class="btn good"
          data-testid="autofix-btn"
          @click="autoFix(placement.id)"
        >
          自动修正
        </button>
      </div>

      <div class="nudge">
        <span class="nudge-label">沿边微调（0.5 mm）</span>
        <div class="dpad">
          <button class="btn icon" title="上移 0.5mm" @click="nudgePlacement(placement.id, 0, -0.5)">↑</button>
          <div class="dpad-mid">
            <button class="btn icon" title="左移 0.5mm" @click="nudgePlacement(placement.id, -0.5, 0)">←</button>
            <button class="btn icon" title="右移 0.5mm" @click="nudgePlacement(placement.id, 0.5, 0)">→</button>
          </div>
          <button class="btn icon" title="下移 0.5mm" @click="nudgePlacement(placement.id, 0, 0.5)">↓</button>
        </div>
      </div>

      <div class="size-edit">
        <div class="size-head">
          <span>牌子尺寸（改后所有 {{ sameTypeCount }} 块同类牌一起受影响）</span>
        </div>
        <div v-if="!sizeInput" class="size-now">
          <strong>{{ type.w }} × {{ type.h }} mm</strong>
          <button class="btn ghost small" data-testid="edit-size-btn" @click="beginSizeEdit">改尺寸</button>
        </div>
        <div v-else class="size-form">
          <label class="field">
            <span>宽</span>
            <div class="input-unit">
              <input v-model="sizeInput.w" type="number" step="1" min="5" />
              <em>mm</em>
            </div>
          </label>
          <label class="field">
            <span>高</span>
            <div class="input-unit">
              <input v-model="sizeInput.h" type="number" step="1" min="5" />
              <em>mm</em>
            </div>
          </label>
          <div class="size-actions">
            <button class="btn small" data-testid="apply-size" @click="applySize">应用</button>
            <button class="btn ghost small" @click="sizeInput = null">取消</button>
          </div>
          <div class="size-steps">
            <button class="btn ghost small" @click="stepSize(-1, 0)">宽 −1</button>
            <button class="btn ghost small" @click="stepSize(1, 0)">宽 +1</button>
            <button class="btn ghost small" @click="stepSize(0, -1)">高 −1</button>
            <button class="btn ghost small" @click="stepSize(0, 1)">高 +1</button>
          </div>
        </div>
      </div>
    </template>
  </section>
</template>
