<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useAppStore } from '../store';
import { visualOf, VISUAL_LABEL } from '../lib/visual';
import type { Batch } from '../types';

const props = defineProps<{ batch: Batch }>();
const store = useAppStore();

const cell = computed(() => props.batch.cells.find((c) => c.cellId === store.selectedCellId.value) ?? null);
const reading = computed(() => (cell.value ? props.batch.readings.find((r) => r.cellId === cell.value!.cellId) : undefined));
const filter = computed(() => store.filters[props.batch.id]);
const info = computed(() => (cell.value ? visualOf(cell.value, props.batch, filter.value) : null));
const remeasure = computed(() => filter.value.remeasures.find((r) => r.cellId === cell.value?.cellId));
const manualExcluded = computed(() => (cell.value ? filter.value.excludedCellIds.includes(cell.value.cellId) : false));

const draftValue = ref<number | null>(null);
const draftNote = ref('');

watch(
  () => [store.selectedCellId.value, props.batch.id],
  () => {
    draftValue.value = remeasure.value?.value ?? null;
    draftNote.value = remeasure.value?.note ?? '';
  },
  { immediate: true },
);

function saveRemeasure(): void {
  if (!cell.value || draftValue.value === null || Number.isNaN(draftValue.value)) return;
  store.addRemeasure(props.batch.id, {
    cellId: cell.value.cellId,
    value: draftValue.value,
    note: draftNote.value || '手动补测',
  });
  store.showToast(`已为 ${cell.value.cellId} 录入补测值,原始状态与理由保留`);
}

function clearRemeasure(): void {
  if (!cell.value) return;
  store.removeRemeasure(props.batch.id, cell.value.cellId);
  draftValue.value = null;
  draftNote.value = '';
}
</script>

<template>
  <div class="panel detail">
    <h3>小格详情</h3>
    <div v-if="!cell" class="muted empty-hint">
      点击地图上的任意小格查看读数。<br />
      切换批次时会按小格编号尽量跟住同一格;边界变更挪走的格不会按位置自动配对。
    </div>

    <template v-else>
      <div class="head">
        <div>
          <div class="cid">{{ cell.cellId }}</div>
          <div class="muted small">
            位置 ({{ cell.x }}, {{ cell.y }})–({{ cell.x + cell.w }}, {{ cell.y + cell.h }}) 米
          </div>
        </div>
        <span class="tag" :class="info!.visual">{{ VISUAL_LABEL[info!.visual] }}</span>
      </div>

      <dl class="rows">
        <dt>原始状态</dt>
        <dd>
          <span class="tag" :class="reading?.status ?? 'unmeasured'">
            {{ reading?.status === 'ok' ? '测了且可用' : reading?.status === 'unmeasured' ? '当天未测' : '测了但不能用' }}
          </span>
          <span v-if="cell.isNew" class="tag ok">本批次新增格</span>
          <span v-if="cell.movedFrom" class="tag unmeasured">
            边界变更:由 ({{ cell.movedFrom.x }}, {{ cell.movedFrom.y }}) 移来
          </span>
        </dd>

        <dt>原始读数</dt>
        <dd>
          <template v-if="reading?.status === 'ok'">
            <strong>{{ reading.value }}</strong> {{ store.dataset.unit }}
            <span v-if="reading.value === 0" class="muted small">(明确测到 0,与未测不同)</span>
          </template>
          <template v-else>无有效读数</template>
        </dd>

        <dt v-if="reading?.reason">原始理由</dt>
        <dd v-if="reading?.reason" class="reason">{{ reading.reason }}<span class="muted small">(补测或勾掉后此理由仍保留)</span></dd>

        <dt>试算动作</dt>
        <dd>
          <button
            class="small-btn"
            :class="{ active: manualExcluded }"
            @click="store.toggleExcludeCell(batch.id, cell.cellId)"
          >
            {{ manualExcluded ? '取消勾掉' : '勾掉此格' }}
          </button>
        </dd>
      </dl>

      <div class="remeasure">
        <h4>临时补测</h4>
        <p class="muted small">
          只影响试算,不改原始记录。原本不能用/未测的格补测后,详情里仍带着原理由。
        </p>
        <div class="form-row">
          <label>补测读数({{ store.dataset.unit }})</label>
          <input v-model.number="draftValue" type="number" min="0" placeholder="例如 6" />
        </div>
        <div class="form-row">
          <label>补测说明</label>
          <input v-model="draftNote" type="text" placeholder="例如 5 月 3 日补测" />
        </div>
        <div class="btn-row">
          <button class="primary" :disabled="draftValue === null || Number.isNaN(draftValue)" @click="saveRemeasure">
            保存补测
          </button>
          <button v-if="remeasure" @click="clearRemeasure">撤销补测</button>
        </div>
        <div v-if="remeasure" class="muted small">
          当前补测值:<strong>{{ remeasure.value }}</strong>({{ remeasure.note }})
        </div>
      </div>
    </template>
  </div>
</template>

<style scoped>
.detail {
  padding: 14px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.empty-hint {
  padding: 18px 6px;
}
.head {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 8px;
}
.cid {
  font-size: 17px;
  font-weight: 700;
  letter-spacing: 0.4px;
}
.rows {
  display: grid;
  grid-template-columns: 72px 1fr;
  gap: 8px 10px;
  margin: 4px 0;
}
.rows dt {
  color: var(--muted);
  font-size: 12.5px;
}
.rows dd {
  margin: 0;
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  align-items: center;
}
.reason {
  background: var(--warn-soft);
  border-radius: 7px;
  padding: 5px 8px;
  font-size: 12.5px;
}
.remeasure {
  border-top: 1px dashed var(--line);
  padding-top: 10px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.form-row {
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.form-row label {
  font-size: 12px;
  color: var(--muted);
}
.btn-row {
  display: flex;
  gap: 8px;
}
.small-btn {
  padding: 3px 10px;
  font-size: 12.5px;
}
</style>
