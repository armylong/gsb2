<script setup lang="ts">
import { computed } from 'vue'
import type { CellDiff, TableDiff } from '../domain/types'

const props = defineProps<{
  diff: TableDiff
}>()

const emit = defineEmits<{
  (event: 'focusCell', cellId: string): void
}>()

const counts = computed(() => ({
  changed: props.diff.changedCells.length,
  added: props.diff.addedCells.length,
  deleted: props.diff.deletedCells.length,
  matched: props.diff.cells.length,
}))

const changed = computed(() =>
  props.diff.changedCells
    .slice()
    .sort((a, b) => {
      const ar = a.currentCell?.row ?? a.originalCell?.row ?? 0
      const br = b.currentCell?.row ?? b.originalCell?.row ?? 0
      return ar - br || (a.currentCell?.col ?? 0) - (b.currentCell?.col ?? 0)
    }),
)

const same = computed(() =>
  props.diff.cells.filter(
    (d) => !d.added.length && !d.lost.length && !d.reordered.length && !d.moved,
  ),
)

const pairLabel = computed(() => (d: CellDiff) => {
  if (d.match === 'id') {
    const c = d.currentCell ?? d.originalCell
    return c ? `第 ${c.row + 1} 行第 ${c.col + 1} 列` : d.key
  }
  return '按内容对应'
})
</script>

<template>
  <section class="diff-panel" aria-label="改动对照">
    <header class="diff-head">
      <div>
        <h2>改动前后对照</h2>
        <p class="muted">
          按数据格比较标题关系。相同 id 或相同内容（值 + 跨度）的格会对应起来；换位置但内容没变的格也算对应。
        </p>
      </div>
      <div class="counts" data-test-diff-counts>
        <span class="chip changed">变动 {{ counts.changed }}</span>
        <span class="chip added">新增格 {{ counts.added }}</span>
        <span class="chip deleted">删除格 {{ counts.deleted }}</span>
        <span class="chip same">未变 {{ same.length }}</span>
      </div>
    </header>

    <div v-if="!changed.length && !props.diff.addedCells.length && !props.diff.deletedCells.length" class="diff-empty">
      当前结构与初始样例一致，没有标题关系变化。
    </div>

    <div v-else class="diff-lists">
      <div v-if="changed.length" class="diff-group">
        <h3>有标题关系变化的数据格（{{ changed.length }}）</h3>
        <article
          v-for="item in changed"
          :key="`changed-${item.key}`"
          class="diff-card"
          :data-diff-cell="item.key"
        >
          <header class="card-head">
            <button class="cell-ref" type="button" @click="emit('focusCell', item.currentCell?.id ?? item.key)">
              {{ pairLabel(item) }}
              <strong v-if="item.currentCell">{{ item.currentCell.value }}</strong>
            </button>
            <span v-if="item.match === 'content'" class="tag relinked">换位对应</span>
            <span v-if="item.moved" class="tag moved">位置改变</span>
          </header>
          <p class="reading-line">
            <span class="muted">原：</span>{{ item.originalReading }}
          </p>
          <p class="reading-line">
            <span class="muted">新：</span>{{ item.currentReading }}
          </p>
          <ul class="change-list">
            <li v-for="(x, i) in item.added" :key="`add-${i}`" class="change added" :data-change="`added`">
              <span class="glyph">＋</span>{{ x.detail }}
            </li>
            <li v-for="(x, i) in item.reordered" :key="`ord-${i}`" class="change reordered" :data-change="`reordered`">
              <span class="glyph">↔</span>{{ x.detail }}
            </li>
            <li v-for="(x, i) in item.lost" :key="`lost-${i}`" class="change lost" :data-change="`lost`">
              <span class="glyph">−</span>{{ x.detail }}
            </li>
          </ul>
        </article>
      </div>

      <div v-if="props.diff.addedCells.length" class="diff-group">
        <h3>新加的数据格（{{ props.diff.addedCells.length }}）</h3>
        <article
          v-for="item in props.diff.addedCells"
          :key="`new-${item.key}`"
          class="diff-card compact"
          data-change="new-cell"
        >
          <header class="card-head">
            <button class="cell-ref" type="button" @click="emit('focusCell', item.key)">
              第 {{ (item.currentCell?.row ?? 0) + 1 }} 行第 {{ (item.currentCell?.col ?? 0) + 1 }} 列
              <strong>{{ item.currentCell?.value }}</strong>
            </button>
            <span class="tag newtag">新增</span>
          </header>
          <p class="reading-line">{{ item.currentReading }}</p>
        </article>
      </div>

      <div v-if="props.diff.deletedCells.length" class="diff-group">
        <h3>已删除的数据格（{{ props.diff.deletedCells.length }}）</h3>
        <article
          v-for="item in props.diff.deletedCells"
          :key="`del-${item.key}`"
          class="diff-card compact"
          data-change="deleted-cell"
        >
          <header class="card-head">
            <span class="cell-ref static">
              第 {{ (item.originalCell?.row ?? 0) + 1 }} 行第 {{ (item.originalCell?.col ?? 0) + 1 }} 列
              <strong>{{ item.originalCell?.value }}</strong>
            </span>
            <span class="tag deltag">已删除</span>
          </header>
          <p class="reading-line">{{ item.originalReading }}</p>
        </article>
      </div>
    </div>
  </section>
</template>

<style scoped>
.diff-panel {
  border: 1px solid var(--line);
  border-radius: 8px;
  background: var(--surface);
  padding: 14px 16px;
  font-size: 13px;
  line-height: 1.55;
}
.diff-head {
  display: flex;
  justify-content: space-between;
  gap: 12px;
  align-items: flex-start;
}
h2 {
  font-size: 15px;
  margin: 0;
}
h3 {
  font-size: 12px;
  letter-spacing: 0.04em;
  color: var(--muted);
  margin: 0 0 8px;
}
.muted {
  color: var(--muted);
}
.diff-head p {
  margin: 2px 0 0;
  font-size: 12px;
  max-width: 60ch;
}
.counts {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
  flex: none;
}
.chip {
  font-size: 11px;
  border-radius: 10px;
  padding: 2px 8px;
  border: 1px solid var(--line);
  background: var(--surface-2);
}
.chip.changed {
  border-color: #bfdbfe;
  background: #eff6ff;
  color: #1e40af;
}
.chip.added {
  border-color: #bbf7d0;
  background: #f0fdf4;
  color: #166534;
}
.chip.deleted {
  border-color: #fecaca;
  background: #fef2f2;
  color: #991b1b;
}
.diff-empty {
  margin-top: 12px;
  padding: 10px 12px;
  border: 1px dashed var(--line);
  border-radius: 6px;
  color: var(--muted);
}
.diff-lists {
  margin-top: 14px;
  display: flex;
  flex-direction: column;
  gap: 16px;
}
.diff-card {
  border: 1px solid var(--line);
  border-radius: 6px;
  padding: 8px 10px;
  margin-bottom: 8px;
  background: #fbfcfd;
}
.diff-card.compact {
  padding: 6px 10px;
}
.card-head {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-bottom: 3px;
}
.cell-ref {
  font: inherit;
  font-size: 12px;
  border: none;
  background: none;
  padding: 0;
  color: #1d4ed8;
  cursor: pointer;
  text-align: left;
}
.cell-ref.static {
  color: var(--ink);
  cursor: default;
}
.cell-ref strong {
  margin-left: 5px;
  font-variant-numeric: tabular-nums;
}
.tag {
  font-size: 10px;
  padding: 0 5px;
  border-radius: 3px;
  flex: none;
}
.relinked {
  background: #ede9fe;
  color: #5b21b6;
}
.moved {
  background: #e0f2fe;
  color: #075985;
}
.newtag {
  background: #dcfce7;
  color: #166534;
}
.deltag {
  background: #fee2e2;
  color: #991b1b;
}
.reading-line {
  margin: 2px 0;
  font-size: 12px;
  white-space: normal;
}
.change-list {
  list-style: none;
  margin: 5px 0 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.change {
  font-size: 12px;
  padding: 3px 7px;
  border-radius: 4px;
  white-space: normal;
}
.glyph {
  display: inline-block;
  width: 16px;
  font-weight: 700;
}
.added {
  background: #f0fdf4;
  color: #166534;
}
.lost {
  background: #fef2f2;
  color: #991b1b;
}
.reordered {
  background: #eff6ff;
  color: #1e40af;
}
</style>
