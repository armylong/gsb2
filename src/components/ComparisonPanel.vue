<script setup lang="ts">
import { computed } from 'vue';
import { useAppStore } from '../store';
import { compareBatches } from '../lib/compare';
import { round2 } from '../lib/geometry';

const store = useAppStore();
const batchA = computed(() => store.batchA.value);
const batchB = computed(() => store.batchB.value);

const cmp = computed(() =>
  compareBatches(store.dataset, batchA.value, batchB.value, store.filters),
);

const hasCommon = computed(() => cmp.value.common.pairs.length > 0);

function fmt(n: number | null, digits = 2): string {
  return n === null ? '—' : round2(n).toFixed(digits);
}

function jumpCell(cellId: string): void {
  store.selectCell(cellId);
  // 共同范围的格在两侧都在;若当前批次已移除该格,切到拥有它的批次
  const inA = batchA.value.cells.some((c) => c.cellId === cellId);
  const inB = batchB.value.cells.some((c) => c.cellId === cellId);
  if (!inA && inB) {
    store.batchAId.value = store.batchBId.value;
  }
  store.centerOnCell(store.batchAId.value, cellId);
}

const maxAbsDiff = computed(() =>
  cmp.value.common.pairs.reduce((m, p) => Math.max(m, Math.abs(p.diff)), 0),
);
</script>

<template>
  <div class="panel compare">
    <h3>对照结果</h3>

    <div v-if="!hasCommon" class="no-common">
      <strong>当前没有共同范围可比。</strong>
      <p class="muted small">
        两个批次没有“同一编号且两侧都有效”的小格(常见于全未测批次,或框选后两侧不相交)。
        可在小格详情里补测几格,共同范围会即时恢复。
      </p>
    </div>
    <div v-else class="common-banner ok-banner">
      共同范围:<strong>{{ cmp.common.pairs.length }}</strong> 个同编号小格 ·
      面积 <strong>{{ cmp.common.commonAreaM2 }} m²</strong>,两侧可直接比较。
    </div>

    <div class="scope-grid">
      <section class="scope">
        <header>全范围 <span class="muted small">(各自全部有效格)</span></header>
        <table>
          <thead>
            <tr><th></th><th>{{ batchA.label.split(' · ')[0] }}</th><th>{{ batchB.label.split(' · ')[0] }}</th></tr>
          </thead>
          <tbody>
            <tr>
              <td class="muted">有效格</td>
              <td>{{ cmp.full.statsA.effectiveCount }}</td>
              <td>{{ cmp.full.statsB.effectiveCount }}</td>
            </tr>
            <tr>
              <td class="muted">计入面积 m²</td>
              <td>{{ round2(cmp.full.statsA.effectiveCount * store.dataset.cellAreaM2) }}</td>
              <td>{{ round2(cmp.full.statsB.effectiveCount * store.dataset.cellAreaM2) }}</td>
            </tr>
            <tr>
              <td class="muted">读数合计</td>
              <td>{{ cmp.full.statsA.sumValue }}</td>
              <td>{{ cmp.full.statsB.sumValue }}</td>
            </tr>
            <tr>
              <td class="muted">密度(株/m²)</td>
              <td :class="{ jump: cmp.full.statsA.density !== null }">{{ fmt(cmp.full.statsA.density) }}</td>
              <td>{{ fmt(cmp.full.statsB.density) }}</td>
            </tr>
            <tr>
              <td class="muted">每格均值</td>
              <td>{{ fmt(cmp.full.statsA.meanPerCell) }}</td>
              <td>{{ fmt(cmp.full.statsB.meanPerCell) }}</td>
            </tr>
          </tbody>
        </table>
      </section>

      <section class="scope" :class="{ dim: !hasCommon }">
        <header>共同范围 <span class="muted small">(同编号配对,不看位置)</span></header>
        <table>
          <thead>
            <tr><th></th><th>批次一</th><th>批次二</th></tr>
          </thead>
          <tbody>
            <tr>
              <td class="muted">配对格</td>
              <td colspan="2">{{ cmp.common.pairs.length }}</td>
            </tr>
            <tr>
              <td class="muted">读数合计</td>
              <td>{{ cmp.common.statsA?.sumValue ?? '—' }}</td>
              <td>{{ cmp.common.statsB?.sumValue ?? '—' }}</td>
            </tr>
            <tr>
              <td class="muted">密度(株/m²)</td>
              <td>{{ fmt(cmp.common.statsA?.density ?? null) }}</td>
              <td>{{ fmt(cmp.common.statsB?.density ?? null) }}</td>
            </tr>
            <tr>
              <td class="muted">每格均值</td>
              <td>{{ fmt(cmp.common.statsA?.meanPerCell ?? null) }}</td>
              <td>{{ fmt(cmp.common.statsB?.meanPerCell ?? null) }}</td>
            </tr>
          </tbody>
        </table>
      </section>
    </div>

    <section v-if="hasCommon" class="diffs">
      <header>共同范围逐格差值(按差别大小排序,点行回到小格)</header>
      <div class="scroll-y diff-table">
        <table>
          <thead>
            <tr><th>小格</th><th>批次一</th><th>批次二</th><th>差值(B−A)</th><th>差别</th></tr>
          </thead>
          <tbody>
            <tr
              v-for="p in cmp.common.pairs"
              :key="p.cellId"
              class="diff-row"
              @click="jumpCell(p.cellId)"
            >
              <td>
                {{ p.cellId }}
                <span v-if="p.sourceA === 'remeasure' || p.sourceB === 'remeasure'" class="tag remeasure">含补测</span>
              </td>
              <td>{{ p.valueA }}</td>
              <td>{{ p.valueB }}</td>
              <td :class="p.diff > 0 ? 'up' : p.diff < 0 ? 'down' : ''">
                {{ p.diff > 0 ? '+' : '' }}{{ p.diff }}
              </td>
              <td class="bar-cell">
                <div class="bar">
                  <div
                    class="bar-fill"
                    :style="{ width: `${maxAbsDiff ? (Math.abs(p.diff) / maxAbsDiff) * 100 : 0}%` }"
                  ></div>
                </div>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>

    <section v-if="hasCommon" class="only-lists">
      <div v-if="cmp.common.onlyA.length">
        <h4>只在批次一有效({{ cmp.common.onlyA.length }})</h4>
        <div class="chips">
          <span v-for="c in cmp.common.onlyA" :key="c.cellId" class="mini-chip" @click="jumpCell(c.cellId)">
            {{ c.cellId.replace('Q-', '') }}
          </span>
        </div>
      </div>
      <div v-if="cmp.common.onlyB.length">
        <h4>只在批次二有效({{ cmp.common.onlyB.length }})</h4>
        <div class="chips">
          <span v-for="c in cmp.common.onlyB" :key="c.cellId" class="mini-chip" @click="jumpCell(c.cellId)">
            {{ c.cellId.replace('Q-', '') }}
          </span>
        </div>
      </div>
    </section>
  </div>
</template>

<style scoped>
.compare {
  padding: 14px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.no-common {
  background: var(--warn-soft);
  border: 1px solid #e3b89f;
  border-radius: 8px;
  padding: 10px 12px;
}
.no-common p {
  margin: 6px 0 0;
}
.ok-banner {
  background: var(--accent-soft);
  border: 1px solid #aed5be;
  color: var(--accent-ink);
  border-radius: 8px;
  padding: 8px 12px;
  font-size: 13px;
}
.scope-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 10px;
}
.scope {
  border: 1px solid var(--line);
  border-radius: 8px;
  overflow: hidden;
}
.scope.dim {
  opacity: 0.55;
}
.scope header,
.diffs > header {
  background: var(--panel-2);
  padding: 7px 10px;
  font-weight: 650;
  font-size: 13px;
  border-bottom: 1px solid var(--line);
}
.scope table {
  font-size: 12.5px;
}
.diffs {
  border: 1px solid var(--line);
  border-radius: 8px;
  overflow: hidden;
}
.diff-table {
  max-height: 280px;
}
.diff-row {
  cursor: pointer;
}
.diff-row:hover td {
  background: var(--accent-soft);
}
.up {
  color: var(--accent-ink);
  font-weight: 650;
}
.down {
  color: var(--warn);
  font-weight: 650;
}
.bar-cell {
  width: 120px;
}
.bar {
  background: var(--gray-soft);
  border-radius: 5px;
  height: 8px;
  overflow: hidden;
}
.bar-fill {
  height: 100%;
  background: linear-gradient(90deg, #7fb596, #2f7d55);
}
.only-lists {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.only-lists h4 {
  font-size: 12.5px;
  color: var(--ink-2);
  margin-bottom: 4px;
}
.chips {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
}
.mini-chip {
  border: 1px solid var(--line-strong);
  border-radius: 6px;
  padding: 1px 7px;
  font-size: 12px;
  cursor: pointer;
  background: var(--panel-2);
}
.mini-chip:hover {
  border-color: var(--accent);
}
</style>
