<script setup lang="ts">
// 单张方向视图卡片：朝向说明 + 4x4 图格 + 对比计数 + 图层/工具切换
import { computed, ref, watch } from 'vue'
import { state, actions } from '../state/store'
import { useActiveArrangement } from '../state/active'
import { VIEW_SPECS, diffGrids, summarizeDiff } from '../domain/views'
import { cellKey, type ViewKey, type ViewCellRef } from '../domain/types'
import ProjectionGrid from './ProjectionGrid.vue'

const props = defineProps<{ view: ViewKey }>()

const spec = computed(() => VIEW_SPECS[props.view])
const layer = ref<'compare' | 'target' | 'actual'>('compare')
const { displayViews } = useActiveArrangement()

// 进入“填目标”入口时默认看目标图层；回到摆积木时默认对比图层
watch(
  () => state.mode,
  (mode) => {
    layer.value = mode === 'target' ? 'target' : 'compare'
  },
  { immediate: true },
)

// 对比始终基于“当前展示的台面”：试摆模式=学生台面；方案审阅模式=所选求解方案
const actual = computed(() => displayViews.value[props.view])
const status = computed(() => diffGrids(state.targets[props.view], actual.value))
const summary = computed(() => summarizeDiff(status.value))

const probeKey = computed(() => (state.probe ? cellKey(state.probe) : null))
const conflictKeys = computed(() => state.solve?.conflictKeys ?? [])

const layerOptions: { key: 'compare' | 'target' | 'actual'; label: string }[] = [
  { key: 'compare', label: '对比' },
  { key: 'target', label: '目标' },
  { key: 'actual', label: '实际' },
]

function onCellClick(ref: ViewCellRef): void {
  if (state.gridTool === 'edit') {
    actions.toggleTargetCell(ref.view, ref.r, ref.c)
  } else {
    actions.setProbe(ref)
  }
}
</script>

<template>
  <section class="view-card card" :class="`view-${view}`">
    <header class="vc-head">
      <div class="vc-title">
        <span class="vc-badge">{{ spec.short }}</span>
        <div>
          <h3>{{ spec.name }}</h3>
          <p class="vc-viewpoint">{{ spec.viewpoint }}</p>
        </div>
      </div>
      <div class="vc-toolrow">
        <div class="seg seg-sm" role="group" aria-label="图层">
          <button
            v-for="opt in layerOptions"
            :key="opt.key"
            type="button"
            :class="{ active: layer === opt.key }"
            @click="layer = opt.key"
          >
            {{ opt.label }}
          </button>
        </div>
        <div class="seg seg-sm tool-seg" role="group" aria-label="点格工具">
          <button type="button" :class="{ active: state.gridTool === 'probe' }" title="点一格，高亮台面投射线" @click="actions.setGridTool('probe')">
            🔍 定位
          </button>
          <button type="button" :class="{ active: state.gridTool === 'edit' }" title="点击图格填写/擦除目标" @click="actions.setGridTool('edit')">
            ✏️ 填写
          </button>
        </div>
      </div>
    </header>

    <div class="vc-orient" aria-label="朝向核对">
      <span class="orient-chip">{{ spec.edgeLabels.top }}</span>
      <span class="orient-chip">{{ spec.edgeLabels.bottom }}</span>
      <span class="orient-chip">{{ spec.edgeLabels.left }}</span>
      <span class="orient-chip">{{ spec.edgeLabels.right }}</span>
    </div>

    <ProjectionGrid
      :spec="spec"
      :layer="layer"
      :status="status"
      :grid="layer === 'target' ? state.targets[view] : actual"
      :filled-tone="layer === 'target' ? 'target' : 'actual'"
      :conflict-keys="conflictKeys"
      :probe-key="probeKey"
      @cell-click="onCellClick"
    />

    <footer class="vc-foot">
      <span class="count count-match"><i></i>吻合 {{ summary.match }}</span>
      <span class="count count-extra"><i></i>多出 {{ summary.extra }}</span>
      <span class="count count-missing"><i></i>少了 {{ summary.missing }}</span>
      <span class="vc-hint">
        {{ state.gridTool === 'edit' ? '点击格子填写/擦除目标' : '点击格子定位台面投射线' }}
      </span>
    </footer>
  </section>
</template>

<style scoped>
.view-card {
  padding: 14px 14px 12px;
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-width: 0;
}
.vc-head {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.vc-title {
  display: flex;
  gap: 10px;
  align-items: flex-start;
}
.vc-badge {
  flex: none;
  width: 34px;
  height: 34px;
  border-radius: 10px;
  display: grid;
  place-items: center;
  font-weight: 800;
  color: #fff;
  font-size: 16px;
  background: linear-gradient(145deg, #6366f1, #4338ca);
  box-shadow: 0 3px 8px rgba(67, 56, 202, 0.35);
}
.view-side .vc-badge {
  background: linear-gradient(145deg, #0ea5e9, #0369a1);
  box-shadow: 0 3px 8px rgba(3, 105, 161, 0.35);
}
.view-top .vc-badge {
  background: linear-gradient(145deg, #14b8a6, #0f766e);
  box-shadow: 0 3px 8px rgba(15, 118, 110, 0.35);
}
.vc-title h3 {
  margin: 0;
  font-size: 16px;
  font-weight: 800;
  color: #0f172a;
}
.vc-viewpoint {
  margin: 2px 0 0;
  font-size: 11.5px;
  line-height: 1.5;
  color: #64748b;
}
.vc-toolrow {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  align-items: center;
  justify-content: space-between;
}
.vc-orient {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}
.orient-chip {
  font-size: 10.5px;
  color: #475569;
  background: #f1f5f9;
  border: 1px solid #e2e8f0;
  border-radius: 999px;
  padding: 2px 8px;
  white-space: nowrap;
}
.vc-foot {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  border-top: 1px dashed #e2e8f0;
  padding-top: 9px;
}
.count {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 12px;
  font-weight: 700;
  color: #334155;
}
.count i {
  width: 10px;
  height: 10px;
  border-radius: 3px;
  display: inline-block;
}
.count-match i { background: #22c55e; }
.count-extra i { background: #f59e0b; }
.count-missing i { background: #3b82f6; }
.vc-hint {
  margin-left: auto;
  font-size: 11px;
  color: #94a3b8;
}
</style>
