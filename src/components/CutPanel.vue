<script setup lang="ts">
import { computed } from 'vue'
import {
  state,
  selectedBoard,
  cutPreview,
  openCut,
  closeCut,
  setCutDirection,
  setCutThickness,
  confirmCut,
  moveOffCutLine,
  toast,
} from '../store'
import { cutDirectionLabel, formatMm } from '../geometry'
import type { CutDirection } from '../types'

const board = selectedBoard
const preview = cutPreview

const directions: { key: CutDirection; label: string }[] = [
  { key: 'left', label: '左' },
  { key: 'right', label: '右' },
  { key: 'top', label: '上' },
  { key: 'bottom', label: '下' },
]

const activeBoard = computed(() => {
  if (state.cut) return state.boards.find((b) => b.id === state.cut!.boardId) ?? null
  return board.value
})

function start() {
  if (board.value) openCut(board.value.id, state.cut?.direction ?? 'right')
}

function moveCrossed() {
  const preview = cutPreview.value
  if (!preview) return
  let moved = 0
  for (const c of [...preview.crossed]) if (moveOffCutLine(c.id)) moved += 1
  if (moved === 0) {
    toast('error', '这些牌附近没有空位，先手动挪开或换一边切')
  }
}

function onThickness(e: Event) {
  const v = Number((e.target as HTMLInputElement).value)
  if (Number.isFinite(v)) setCutThickness(v)
}
</script>

<template>
  <section class="panel">
    <h2>切余料</h2>

    <template v-if="!state.cut">
      <p class="panel-hint">
        {{ board ? `当前板：${board.name}` : '先在中间点一张板' }}。从一边切下一条矩形余料，余料会变成一张新板继续排。
      </p>
      <button class="btn wide cut-start" :disabled="!board" data-testid="start-cut" @click="start">
        用「{{ board?.name ?? '—' }}」切余料
      </button>
    </template>

    <template v-else-if="preview">
      <div class="cut-board">
        <span class="cut-board-name">{{ activeBoard?.name }}</span>
        <span class="cut-board-dim">{{ formatMm(activeBoard?.w ?? 0) }} × {{ formatMm(activeBoard?.h ?? 0) }}</span>
      </div>

      <div class="cut-direction">
        <span class="label">从哪边切</span>
        <div class="seg">
          <button
            v-for="d in directions"
            :key="d.key"
            class="seg-btn"
            :class="{ active: state.cut.direction === d.key }"
            :data-testid="`cut-dir-${d.key}`"
            @click="setCutDirection(d.key)"
          >
            {{ d.label }}
          </button>
        </div>
      </div>

      <label class="field">
        <span>裁条宽度（余料厚度）</span>
        <div class="input-unit">
          <input
            type="number"
            min="1"
            step="5"
            :value="state.cut.thickness"
            data-testid="cut-thickness"
            @change="onThickness"
          />
          <em>mm</em>
        </div>
      </label>

      <div class="cut-summary">
        <div class="kv-row">
          <span>余料</span>
          <strong>{{ formatMm(preview.offcut.w) }} × {{ formatMm(preview.offcut.h) }} mm</strong>
        </div>
        <div class="kv-row">
          <span>剩余</span>
          <strong>{{ formatMm(preview.remaining.w) }} × {{ formatMm(preview.remaining.h) }} mm</strong>
        </div>
      </div>

      <div class="cut-cross" :class="{ bad: preview.crossed.length > 0 }" data-testid="cut-crossed">
        <template v-if="preview.error">
          <div class="cut-error">{{ preview.error }}</div>
        </template>
        <template v-else-if="preview.crossed.length">
          <div class="cut-cross-title">
            这一刀会经过 {{ preview.crossed.length }} 块已放的牌子：
          </div>
          <ul>
            <li v-for="c in preview.crossed" :key="c.id">
              {{ c.name }}（{{ formatMm(c.rect.x) }}, {{ formatMm(c.rect.y) }} · {{ formatMm(c.rect.w) }}×{{ formatMm(c.rect.h) }}）
            </li>
          </ul>
          <div class="cut-cross-hint">
            先挪开这些牌再切；切下后它们仍留在原板上。
            <button class="btn small cut-move-btn" data-testid="cut-autofix" @click="moveCrossed">
              自动挪开这 {{ preview.crossed.length }} 块
            </button>
          </div>
        </template>
        <template v-else>
          <div class="cut-clear">✓ 刀线不经过任何已放的牌子</div>
        </template>
        <div v-if="preview.featureConflicts.length" class="cut-cross-title">
          {{ preview.featureConflicts.join('；') }}
        </div>
        <div v-if="preview.carried.length" class="cut-carry">
          有 {{ preview.carried.length }} 块牌正好落在余料里，会跟着余料一起搬过去。
        </div>
      </div>

      <div class="btn-grid">
        <button
          class="btn good"
          :disabled="!preview.valid"
          :title="preview.valid ? '确认切下余料' : '刀线会经过牌子或缺口'"
          data-testid="confirm-cut"
          @click="confirmCut()"
        >
          确认切下
        </button>
        <button class="btn ghost" data-testid="cancel-cut" @click="closeCut">取消</button>
      </div>
      <p class="panel-hint">方向：{{ cutDirectionLabel(state.cut.direction) }}切下一条 {{ formatMm(state.cut.thickness) }} mm 的料。</p>
    </template>
  </section>
</template>
