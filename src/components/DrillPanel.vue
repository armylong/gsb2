<script setup lang="ts">
import { useLeaveGuard } from '../store/leaveGuard'
import { useDrafts } from '../store/drafts'
import type { SaveMode } from '../services/fakeSave'

const guard = useLeaveGuard()
const drafts = useDrafts()

const modes: { value: SaveMode; label: string; hint: string }[] = [
  { value: 'success', label: '成功（约 0.7s）', hint: '保存成功后落库并离开' },
  { value: 'slow', label: '慢回（约 2.4s）', hint: '留出时间在保存途中再点一个去处' },
  { value: 'fail', label: '失败（约 0.6s）', hint: '返回失败，原稿与编辑稿都保留' }
]

function resetDrafts(): void {
  drafts.resetAll()
  window.location.assign('/')
}
</script>

<template>
  <section class="drill-panel" aria-label="演练控制台">
    <div class="drill-row">
      <span class="drill-title">演练控制台</span>
      <div class="mode-group" role="group" aria-label="假保存模式">
        <button
          v-for="m in modes"
          :key="m.value"
          type="button"
          class="btn btn-small"
          :class="{ 'btn-active': guard.state.saveMode === m.value }"
          :title="m.hint"
          @click="guard.changeSaveMode(m.value)"
        >
          {{ m.label }}
        </button>
      </div>
      <button type="button" class="btn btn-small" @click="guard.injectOrphan()">
        注入迟到的保存结果
      </button>
      <button type="button" class="btn btn-small btn-danger-ghost" @click="resetDrafts">
        重置全部草稿并刷新
      </button>
      <button type="button" class="btn btn-small" @click="guard.clearLogs()">清空日志</button>
    </div>
    <ol class="drill-logs">
      <li v-for="entry in guard.state.logs" :key="entry.id" :class="`log-${entry.tone}`">
        <span class="log-time">{{ entry.time }}</span>
        <span class="log-text">{{ entry.text }}</span>
      </li>
      <li v-if="guard.state.logs.length === 0" class="log-empty muted small">
        日志区：拦截、改向、保存结果、历史位置都会记录在这里。
      </li>
    </ol>
  </section>
</template>
