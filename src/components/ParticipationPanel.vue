<script setup lang="ts">
import { computed, ref } from 'vue';
import { useAppStore } from '../store';
import { computeParticipation } from '../lib/engine';
import type { Batch } from '../types';

const props = defineProps<{ batch: Batch }>();
const store = useAppStore();
const open = ref(false);

const participation = computed(() =>
  computeParticipation(props.batch, store.filters[props.batch.id], store.dataset.cellAreaM2),
);

const effectiveSorted = computed(() =>
  [...participation.value.effective].sort((a, b) => a.cellId.localeCompare(b.cellId)),
);
const excludedSorted = computed(() =>
  [...participation.value.excluded].sort((a, b) => a.cellId.localeCompare(b.cellId)),
);
</script>

<template>
  <div class="participation">
    <button class="ghost toggle" @click="open = !open">
      <span class="caret">{{ open ? '▾' : '▸' }}</span>
      本次参与 {{ participation.effective.length }} 格 · 实际计入面积
      {{ participation.effectiveAreaM2 }} m²
      / 布置 {{ participation.totalLayoutAreaM2 }} m²
    </button>

    <div v-if="open" class="body scroll-y">
      <h4>参与汇总的小格({{ participation.effective.length }})</h4>
      <div class="chips">
        <span
          v-for="c in effectiveSorted"
          :key="c.cellId"
          class="chip"
          :class="{ remeasure: c.source === 'remeasure' }"
          :title="c.source === 'remeasure' ? `补测格 · 原始:${c.originalStatus === 'unmeasured' ? '当天未测' : '测了不能用'}${c.originalReason ? ` · ${c.originalReason}` : ''}` : '原始有效读数'"
          @click="store.selectCell(c.cellId)"
        >
          {{ c.cellId.replace('Q-', '') }}
          <b>{{ c.value }}</b>
          <i v-if="c.source === 'remeasure'">补</i>
        </span>
      </div>

      <h4>未计入的小格({{ participation.excluded.length }})</h4>
      <table v-if="participation.excluded.length">
        <thead>
          <tr><th>小格</th><th>排除原因</th><th>原始状态 / 理由</th></tr>
        </thead>
        <tbody>
          <tr v-for="e in excludedSorted" :key="e.cellId" @click="store.selectCell(e.cellId)">
            <td>{{ e.cellId }}</td>
            <td><span class="tag excluded">{{ e.reasonText }}</span></td>
            <td class="muted small">
              {{ e.originalStatus === 'ok' ? '有效' : e.originalStatus === 'unmeasured' ? '当天未测' : '测了不能用' }}
              <template v-if="e.originalReason"> · {{ e.originalReason }}</template>
            </td>
          </tr>
        </tbody>
      </table>
      <p v-else class="muted small">没有被排除的小格。</p>
    </div>
  </div>
</template>

<style scoped>
.participation {
  border-top: 1px dashed var(--line);
  padding-top: 8px;
}
.toggle {
  width: 100%;
  text-align: left;
  font-size: 12.5px;
  padding: 4px 2px;
}
.caret {
  display: inline-block;
  width: 14px;
}
.body {
  max-height: 260px;
  margin-top: 6px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding-right: 4px;
}
h4 {
  font-size: 12.5px;
  color: var(--ink-2);
}
.chips {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
}
.chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  border: 1px solid var(--line-strong);
  background: var(--panel-2);
  border-radius: 7px;
  padding: 2px 7px;
  font-size: 12px;
  cursor: pointer;
}
.chip b {
  color: var(--accent-ink);
}
.chip i {
  font-style: normal;
  background: var(--purple-soft);
  color: var(--purple);
  border-radius: 5px;
  padding: 0 4px;
  font-size: 10.5px;
}
.chip.remeasure {
  border-color: var(--purple);
}
tr {
  cursor: pointer;
}
tr:hover td {
  background: var(--panel-2);
}
</style>
