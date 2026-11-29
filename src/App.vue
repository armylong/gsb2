<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { useAppStore } from './store';
import { buildShareUrl } from './lib/share';
import BatchCard from './components/BatchCard.vue';
import ComparisonPanel from './components/ComparisonPanel.vue';

const store = useAppStore();
const batchA = computed(() => store.batchA.value);
const batchB = computed(() => store.batchB.value);
const batchAId = computed(() => store.batchAId.value);
const batchBId = computed(() => store.batchBId.value);
const importToken = ref('');
const shareOpen = ref(false);
const shareUrl = ref('');

onMounted(() => {
  store.applyShareFromUrl();
});

/**
 * 批次切换时按稳定编号跟住当前小格:
 * 编号在新批次存在 → 居中;不存在(移除/未划入)→ 只提示,绝不就近自动配对。
 */
watch(
  [batchAId, batchBId],
  () => {
    const id = store.selectedCellId.value;
    if (!id) return;
    for (const bid of [batchAId.value, batchBId.value]) {
      const batch = store.dataset.batches.find((b) => b.id === bid)!;
      if (batch.cells.some((c) => c.cellId === id)) {
        store.centerOnCell(bid, id);
      }
    }
  },
);

async function openShare(): Promise<void> {
  const state = {
    datasetId: store.dataset.id,
    datasetVersion: store.dataset.version,
    batchA: batchAId.value,
    batchB: batchBId.value,
    filters: JSON.parse(JSON.stringify(store.filters)),
  };
  shareUrl.value = buildShareUrl(state);
  shareOpen.value = true;
}

function doImport(): void {
  const token = importToken.value.trim().replace(/^.*#s=/, '');
  if (!token) return;
  if (store.importShareToken(token)) importToken.value = '';
}

function resetAll(): void {
  for (const id of Object.keys(store.filters)) store.resetFilter(id);
  store.selectCell(null);
  for (const b of store.dataset.batches) store.resetView(b.id);
  store.showToast('已重置全部试算条件与视口');
}
</script>

<template>
  <div class="page">
    <header class="topbar">
      <div>
        <h1>校园植被样方 · 重复采样对照</h1>
        <p class="muted small">
          {{ store.dataset.name }}(数据 v{{ store.dataset.version }}) · 小格 {{ store.dataset.cellAreaM2 }} m² ·
          读数单位 {{ store.dataset.unit }}
        </p>
      </div>
      <div class="top-actions">
        <button class="primary" @click="openShare">分享筛选条件</button>
        <button @click="resetAll">全部重置</button>
      </div>
    </header>

    <div v-if="shareOpen" class="panel share-box">
      <h3>分享给同事</h3>
      <p class="muted small">
        链接只包含批次选择与试算条件(框选坐标、勾掉格、补测值),不含读数本身。
        对方在同一版本数据下打开,必然重现完全相同的全范围 / 共同范围对照。
      </p>
      <input type="text" readonly :value="shareUrl" @focus="($event.target as HTMLInputElement).select()" />
      <div class="share-actions">
        <button class="primary" @click="store.copyShareLink()">复制链接</button>
        <button @click="shareOpen = false">收起</button>
      </div>
      <div class="import-row">
        <input v-model="importToken" type="text" placeholder="或粘贴同事发来的分享链接 / 条件串" />
        <button @click="doImport">载入条件</button>
      </div>
    </div>

    <main class="grid">
      <BatchCard :batch="batchA" side="A" />
      <BatchCard :batch="batchB" side="B" />
    </main>

    <ComparisonPanel />

    <footer class="muted small foot">
      配对规则:共同范围只按跨批次稳定的小格编号(cellId)配对,几何位置不参与;
      边界变更中移走的格用虚影/箭头标出,不会因位置靠近自动对上。
      框选与视口都以米为数据坐标存储,缩放和平移只改变显示,不改变选区实际范围。
    </footer>

    <div v-if="store.toast.value" class="toast">{{ store.toast.value }}</div>
  </div>
</template>

<style scoped>
.page {
  max-width: 1560px;
  margin: 0 auto;
  padding: 18px 22px 40px;
  display: flex;
  flex-direction: column;
  gap: 16px;
}
.topbar {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 16px;
  flex-wrap: wrap;
}
.topbar h1 {
  font-size: 20px;
}
.topbar p {
  margin: 4px 0 0;
}
.top-actions {
  display: flex;
  gap: 8px;
}
.grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 16px;
  align-items: start;
}
@media (max-width: 1100px) {
  .grid {
    grid-template-columns: 1fr;
  }
}
.share-box {
  padding: 14px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.share-actions {
  display: flex;
  gap: 8px;
}
.import-row {
  display: flex;
  gap: 8px;
  margin-top: 6px;
  border-top: 1px dashed var(--line);
  padding-top: 10px;
}
.foot {
  line-height: 1.7;
}
</style>
