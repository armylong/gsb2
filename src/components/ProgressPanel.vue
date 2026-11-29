<script setup lang="ts">
import { inject, computed } from 'vue'
import { STORE_KEY } from '../injection'

const store = inject(STORE_KEY)!

const hasProgress = computed(() => store.progress.value.rowIndex >= 0)

const progressLabel = computed(() => {
  if (!hasProgress.value) return '尚未开始'
  const row = store.workingBuild.value.rows[store.progress.value.rowIndex]
  if (!row) return '–'
  const done = store.progress.value.consumed >= row.needed
  return `第 ${store.progress.value.rowIndex + 1} 行${done ? ' 已织完' : `织到第 ${store.progress.value.consumed} 针`}`
})

function jumpReconfirm(): void {
  const spot = store.reconfirm.value
  if (!spot) return
  if (spot.cell) {
    store.gotoCell(spot.cell)
  } else {
    store.gotoRow(spot.rowIndex)
  }
}
</script>

<template>
  <div class="card no-print">
    <div class="card-title">织作进度</div>

    <div
      v-if="store.reconfirm.value"
      class="banner error"
      style="align-items: flex-start; flex-direction: column"
    >
      <div>
        🚩 第 {{ store.reconfirm.value.rowIndex + 1 }} 行有改动落在已织进度之前:
        {{ store.reconfirm.value.reason }}
      </div>
      <button class="danger small" @click="jumpReconfirm">跳到第一个要重新确认的位置</button>
    </div>

    <div class="stat-grid" style="grid-template-columns: 1fr 1fr">
      <div class="stat">
        <span class="k">当前进度</span>
        <span class="v" style="font-size: 15px; line-height: 1.4">{{ progressLabel }}</span>
      </div>
      <div class="stat">
        <span class="k">走行器位置</span>
        <span class="v" style="font-size: 15px; line-height: 1.4">
          第 {{ store.walker.rowIndex + 1 }} 行 · 第 {{ store.walker.consumed }} 针
        </span>
      </div>
    </div>

    <div class="toolbar">
      <button class="primary" @click="store.markProgress()">📍 记下织到这里</button>
      <button :disabled="!hasProgress" @click="store.clearProgress()">清除进度</button>
    </div>

    <p class="small muted" style="margin-bottom: 0">
      进度会按样图分别存在本机。试改只影响尚未织的行时可直接接着做;
      一旦改动追到进度之前的针数, 上方会亮出第一个需要重新确认的格子。
    </p>
  </div>
</template>
