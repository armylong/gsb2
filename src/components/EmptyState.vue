<script setup lang="ts">
import { computed } from 'vue'
import { reading } from '../store/console'
import { clearFilters, toggleAbnormalOnly } from '../store/navigation'
import { PROCESSES } from '../data/processes'

const activeProcessName = computed(() =>
  reading.processFilter === 'all'
    ? ''
    : PROCESSES.find((p) => p.key === reading.processFilter)?.name ?? '',
)
</script>

<template>
  <div class="empty-state" role="status">
    <div class="empty-illu" aria-hidden="true">
      <svg width="88" height="88" viewBox="0 0 96 96" fill="none">
        <rect x="14" y="10" width="68" height="76" rx="6" fill="#fbf7ea" stroke="#c7b890" stroke-width="2" />
        <path d="M26 30h44M26 42h44M26 54h28" stroke="#c7b890" stroke-width="3" stroke-linecap="round" />
        <circle cx="66" cy="66" r="16" fill="#f4eedd" stroke="#b5402c" stroke-width="3" />
        <path d="m78 78 10 10" stroke="#b5402c" stroke-width="4" stroke-linecap="round" />
        <path d="M59 66h14M66 59v14" stroke="#b5402c" stroke-width="2.6" stroke-linecap="round" />
      </svg>
    </div>
    <h2>当前筛选下没有匹配的工序回报</h2>
    <p class="empty-desc">
      <template v-if="activeProcessName">工序「{{ activeProcessName }}」</template>
      <template v-if="reading.abnormalOnly">
        {{ activeProcessName ? '且' : '' }}仅看异常
      </template>
      的组合暂时没有事件。回放仍在继续，新事件到达后会自动出现在结果中。
    </p>
    <div class="empty-actions">
      <button class="btn btn-vermilion" @click="clearFilters">清除全部筛选，回到刚才的阅读位置</button>
      <button v-if="reading.abnormalOnly" class="btn btn-ghost" @click="toggleAbnormalOnly">
        关闭「只看异常」
      </button>
    </div>
    <p class="empty-hint">
      也可以按 <kbd>Esc</kbd> 解除筛选并回位
    </p>
  </div>
</template>

<style scoped>
.empty-state {
  margin: 48px auto;
  max-width: 460px;
  text-align: center;
  padding: 40px 28px;
  border: 1.5px dashed var(--line-strong);
  border-radius: 14px;
  background: rgba(251, 247, 234, 0.7);
}
.empty-illu {
  display: flex;
  justify-content: center;
  margin-bottom: 14px;
  opacity: 0.9;
}
h2 {
  margin: 0 0 10px;
  font-family: var(--font-serif);
  font-size: 19px;
  color: var(--ink);
}
.empty-desc {
  margin: 0 0 20px;
  font-size: 13.5px;
  line-height: 1.8;
  color: var(--ink-soft);
}
.empty-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  justify-content: center;
}
.empty-hint {
  margin: 16px 0 0;
  font-size: 12px;
  color: var(--ink-faint);
}
kbd {
  font-family: var(--font-mono);
  font-size: 11px;
  background: #fff;
  border: 1px solid var(--line-strong);
  border-bottom-width: 2px;
  border-radius: 5px;
  padding: 1px 6px;
  color: var(--ink-soft);
}
</style>
