<script setup lang="ts">
import { useStore } from '../store'
import AutoBlockCard from './AutoBlockCard.vue'
import ConflictCard from './ConflictCard.vue'

const store = useStore()
</script>

<template>
  <section class="workbench">
    <div class="panel-head">
      <div>
        <h2>合并工作台</h2>
        <p class="muted">
          自动块已经进了合并预览；冲突块可以逐块独立处理——一块没决定不影响处理别的。
        </p>
      </div>
      <div class="nav-keys">
        <button class="btn" @click="store.stepConflict(-1)">↑ 上一个未解决 (k)</button>
        <button class="btn" @click="store.stepConflict(1)">下一个未解决 (j) ↓</button>
      </div>
    </div>

    <div v-if="store.unresolved.length" class="progress-banner">
      还有 <strong>{{ store.unresolved.length }}</strong> 个冲突未解决，
      已解决 {{ store.stats.resolvedCount }} / {{ store.stats.total }}。
    </div>
    <div v-else class="progress-banner progress-done">
      所有冲突都已处理，可以去「最终对比与确认」检查全文了。
    </div>

    <div class="block-list">
      <template v-for="block in store.mergedState.blocks" :key="block.blockId">
        <AutoBlockCard v-if="block.kind === 'auto'" :block="block" />
        <ConflictCard
          v-else
          :block="block"
          :stale-resolution="store.mergedState.stale.get(block.blockId)"
        />
      </template>
    </div>

    <div v-if="store.mergedState.vanished.length" class="vanished-note">
      目标分支的新提交让 {{ store.mergedState.vanished.length }}
      个旧冲突块不再存在，对应的旧决定已自动放弃：
      <code>{{ store.mergedState.vanished.join(', ') }}</code>
    </div>

    <div class="bottom-actions">
      <button class="btn" @click="store.setTab('diff')">← 回看分支改动</button>
      <button class="btn btn-primary" @click="store.setTab('review')">最终对比与确认 →</button>
    </div>
  </section>
</template>
