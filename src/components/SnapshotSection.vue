<script setup lang="ts">
import { computed } from 'vue'
import { state, actions } from '../store'
import { buildSnapshotChart } from '../lib/chart-model'
import TimelineChart from './TimelineChart.vue'

const snapshotModels = computed(() =>
  state.snapshots.map((s) => ({ snap: s, model: buildSnapshotChart(s, state.events) })),
)

function snapTime(ts: number): string {
  return new Date(ts).toLocaleString('zh-CN', { hour12: false })
}
</script>

<template>
  <section class="card" aria-label="固定时间线对照">
    <div class="card-head">
      <div>
        <h2 class="card-title">📌 固定时间线对照</h2>
        <p class="card-sub">
          点时间线工具栏的「固定当前时间线」可把改动前的事件位置与配对存档；之后调整校准只重绘主图，固定线保持原样，
          并可把它作为紫色虚影叠加到主图上直接对比位移。
        </p>
      </div>
      <div class="spacer"></div>
      <button v-if="state.snapshots.length" class="btn btn-sm btn-ghost" @click="actions.clearSnapshots()">清空固定线</button>
    </div>

    <div v-if="!state.snapshots.length" class="empty-hint">
      还没有固定线。建议流程：先在下方校准面板演练「+30s」调整 <b>之前</b> 点「固定当前时间线」，调整后即可对照。
    </div>

    <div v-else class="snap-grid">
      <article v-for="{ snap, model } in snapshotModels" :key="snap.id" class="snap-card">
        <div class="snap-head">
          <span class="badge badge-ghost">固定线 v{{ snap.versionSeq }}</span>
          <div>
            <div class="snap-title">{{ snap.label }}</div>
            <div class="snap-meta">{{ snapTime(snap.createdAt) }} · 容差 ±{{ snap.tolerance }}s · {{ snap.pairs.length }} 条配对</div>
          </div>
          <div class="snap-actions">
            <button
              class="btn btn-sm"
              :class="{ 'btn-primary': state.overlaySnapshotIds.includes(snap.id) }"
              @click="actions.toggleOverlay(snap.id)"
            >
              {{ state.overlaySnapshotIds.includes(snap.id) ? '取消叠加' : '叠加主图' }}
            </button>
            <button class="icon-btn" aria-label="删除固定线" @click="actions.removeSnapshot(snap.id)">✕</button>
          </div>
        </div>
        <div class="snap-body">
          <TimelineChart
            :domain="snap.domain"
            :marks="model.marks"
            :links="model.links"
            :calibs="model.calibs"
            :ghosts="[]"
            :interactive="false"
          />
        </div>
      </article>
    </div>
  </section>
</template>

<style scoped>
.empty-hint {
  font-size: 12.5px;
  color: var(--muted);
  background: var(--surface-2);
  border: 1px dashed var(--axis);
  border-radius: 10px;
  padding: 18px;
  text-align: center;
}
</style>
