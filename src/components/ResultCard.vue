<script setup lang="ts">
import SourceMarkerRow from './SourceMarkerRow.vue'
import type { SearchResult, SourceMarker } from '../types'

defineProps<{
  result: SearchResult
  markers: SourceMarker[]
  selected: string[]
  rowName: string
  debug?: boolean
}>()

const emit = defineEmits<{
  'update:selected': [ids: string[]]
}>()
</script>

<template>
  <article class="result-card">
    <div class="result-card__main">
      <h3 class="result-card__title" :title="result.title">{{ result.title }}</h3>
      <!--
        data-marker-budget 锚定标记容器本身：
        它的宽度就是 flex 分配给标记行的真实剩余空间，
        组件直接以 clientWidth 为预算，与标题保宽口径一致。
      -->
      <div v-if="markers.length" class="result-card__markers" data-marker-budget>
        <SourceMarkerRow
          :markers="markers"
          :model-value="selected"
          :row-name="rowName"
          :debug="debug"
          @update:model-value="emit('update:selected', $event)"
        />
      </div>
      <p v-else class="result-card__empty">本结果没有来源标记</p>
    </div>
    <p class="result-card__snippet">{{ result.snippet }}</p>
  </article>
</template>

<style scoped>
.result-card {
  padding: 14px 16px;
  border: 1px solid var(--border, #cbd5e1);
  border-radius: 12px;
  background: #fff;
}

.result-card__main {
  display: flex;
  align-items: flex-start;
  gap: 12px;
  min-width: 0;
}

.result-card__title {
  /*
    标题保宽：基准 12em 且不增长，长标题在此宽度内省略；
    min-width 保证极端窄面板下标题也不会被压没。
  */
  flex: 0 1 12em;
  min-width: 12em;
  margin: 0;
  font-size: 1rem;
  line-height: 1.5;
  color: #0f172a;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.result-card__markers {
  /* 吃掉除标题 12em 外的全部剩余空间，min-width:0 允许收缩到 0 */
  flex: 1 1 0;
  min-width: 0;
}

.result-card__empty {
  margin: 0;
  font-size: 0.8rem;
  color: #94a3b8;
}

.result-card__snippet {
  margin: 8px 0 0;
  font-size: 0.85rem;
  color: #475569;
  line-height: 1.6;
}
</style>
