<script setup lang="ts">
import { inject, computed } from 'vue'
import { STITCH_KINDS, STITCH_META } from '../engine/stitch'
import type { StitchKind } from '../engine/types'
import { STORE_KEY } from '../injection'

const store = inject(STORE_KEY)!

const editRowIndex = computed(() => {
  if (!store.hasDraft.value) return -1
  const row = store.workingBuild.value.rows.find(
    (r) => r.source.id === store.draft.rowId,
  )
  return row ? row.rowIndex : -1
})

const originalRow = computed(() =>
  editRowIndex.value >= 0 ? store.originalBuild.value.rows[editRowIndex.value] : undefined,
)
const trialRow = computed(() =>
  editRowIndex.value >= 0 ? store.workingBuild.value.rows[editRowIndex.value] : undefined,
)

const divergenceText = computed(() => {
  const d = store.divergenceRow.value
  if (d < 0) return '针数与原稿完全一致'
  return `从第 ${d + 1} 行开始针数和原稿不一样`
})

function bump(delta: number): void {
  const next = store.draft.repeat + delta
  if (next >= 1 && next <= 6) store.draft.repeat = next
}
</script>

<template>
  <div class="card no-print">
    <div class="card-title">试改台</div>

    <div v-if="!store.hasDraft.value" class="muted small">
      在方格图里点任意一行的「✎ 试改此行」, 就能改这一行的加减针记号或花样重复份数。
      修改先试用不落地: 可转一圈回看原稿, 满意后「采用」, 采用后还能「撤回」。
    </div>

    <template v-else>
      <div class="toolbar" style="justify-content: space-between; margin-bottom: 10px">
        <strong>正在试改第 {{ editRowIndex + 1 }} 行</strong>
        <div class="stepper">
          <span class="small muted">花样重复份数</span>
          <button :disabled="store.draft.repeat <= 1" @click="bump(-1)">−</button>
          <span class="n">{{ store.draft.repeat }}</span>
          <button :disabled="store.draft.repeat >= 6" @click="bump(1)">+</button>
        </div>
      </div>

      <div class="small muted" style="margin-bottom: 6px">
        记号(花样一份, 不含两边边针):
      </div>
      <div class="trial-motif" style="margin-bottom: 12px">
        <div v-for="(s, i) in store.draft.motif" :key="i" class="trial-cell">
          <select
            :value="s.kind"
            @change="store.draftSetKind(i, ($event.target as HTMLSelectElement).value as StitchKind)"
          >
            <option v-for="k in STITCH_KINDS" :key="k" :value="k">
              {{ STITCH_META[k].glyph }} {{ STITCH_META[k].label }}
            </option>
          </select>
          <button
            class="ghost small"
            style="color: var(--red); padding: 0"
            :disabled="store.draft.motif.length <= 1"
            @click="store.draftRemoveStitch(i)"
          >删除</button>
        </div>
        <button class="small" @click="store.draftAddStitch('K')">+ 加一格</button>
      </div>

      <div v-if="trialRow" class="stat-grid" style="grid-template-columns: repeat(3, 1fr)">
        <div class="stat">
          <span class="k">本行需要吃</span>
          <span
            :class="['v', originalRow && trialRow.needed !== originalRow.needed ? 'delta-up' : '']"
            style="font-size: 17px"
          >{{ trialRow.needed }} 针</span>
        </div>
        <div class="stat">
          <span class="k">行前可用</span>
          <span class="v" style="font-size: 17px">{{ trialRow.before }} 针</span>
        </div>
        <div class="stat">
          <span class="k">行后变成</span>
          <span
            :class="['v', originalRow && trialRow.after !== originalRow.after
              ? trialRow.after > trialRow.before ? 'delta-up' : 'delta-down'
              : '']"
            style="font-size: 17px"
          >{{ trialRow.after }} 针</span>
        </div>
      </div>

      <div v-for="issue in trialRow?.issues ?? []" :key="issue.code" class="banner" :class="issue.level">
        {{ issue.level === 'error' ? '⛔' : '⚠️' }} {{ issue.message }}
      </div>

      <div class="banner" :class="store.divergenceRow.value >= 0 ? 'warn' : 'success'">
        🔍 {{ divergenceText }}
      </div>

      <div class="toolbar" style="margin-top: 12px">
        <button
          :class="store.viewOriginal.value ? '' : 'primary'"
          @click="store.viewOriginal.value = !store.viewOriginal.value"
        >
          {{ store.viewOriginal.value ? '回到试改稿' : '转一圈看原稿' }}
        </button>
        <button class="primary" @click="store.adoptTrial()">✓ 采用此修改</button>
        <button class="danger" @click="store.discardTrial()">放弃</button>
      </div>
      <p class="small muted" style="margin: 8px 0 0">
        「转一圈看原稿」只切换视图不动数据; 采用后修改才写进工作稿, 可用下方「撤回上一次采用」还原。
      </p>
    </template>

    <div v-if="store.committedEdits.value.length > 0" style="margin-top: 12px">
      <div class="small muted" style="margin-bottom: 6px">
        已采用 {{ store.committedEdits.value.length }} 处修改
      </div>
      <div class="toolbar">
        <button
          :disabled="store.undoStack.value.length === 0 || store.hasDraft.value"
          @click="store.undoAdopt()"
        >↩ 撤回上一次采用</button>
        <button
          :disabled="store.hasDraft.value"
          class="danger"
          @click="store.resetAll()"
        >全部还原成原稿</button>
      </div>
    </div>
  </div>
</template>
