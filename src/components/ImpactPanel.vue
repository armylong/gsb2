<script setup lang="ts">
import { computed } from 'vue'
import { applyDraft, discardDraft, impact } from '../store'
import { USAGE_LABELS, BASE_LABELS } from '../theme/presets'

const hasChanges = computed(() => {
  const i = impact.value
  return !!i && (i.light.length > 0 || i.dark.length > 0)
})

const errorCount = computed(() => {
  const i = impact.value
  if (!i) return 0
  return [...i.light, ...i.dark].filter((c) => c.after.error).length
})

function label(token: string): string {
  return USAGE_LABELS[token] ?? BASE_LABELS[token] ?? token
}

const modeTabs = [
  { mode: 'light' as const, label: '普通' },
  { mode: 'dark' as const, label: '暗色' },
]
</script>

<template>
  <div v-if="impact" class="impact-panel">
    <div class="impact-head">
      <strong>待确认的修改</strong>
      <span v-if="!hasChanges" class="muted">（与当前主题一致）</span>
      <span v-if="errorCount" class="err-count">⚠ {{ errorCount }} 处解析失败</span>
      <span class="spacer" />
      <button class="apply" :disabled="!hasChanges" @click="applyDraft">应用这一组修改</button>
      <button class="discard" @click="discardDraft">放弃</button>
    </div>
    <p class="hint">确认前可先对照下表的前后色值；也可以在预览列选择「草稿」直接试挂。</p>

    <div v-for="t in modeTabs" :key="t.mode" class="mode-block">
      <template v-if="impact[t.mode].length">
        <h4>{{ t.label }}模式 · {{ impact[t.mode].length }} 项变化</h4>
        <div v-for="c in impact[t.mode]" :key="c.token" class="change-row">
          <span class="token" :title="label(c.token)">{{ c.token }}</span>
          <span class="snap">
            <template v-if="c.before.error"><span class="err">✕ {{ c.before.error }}</span></template>
            <template v-else><span class="sw" :style="{ background: c.before.css ?? undefined }" />{{ c.before.css }}</template>
          </span>
          <span class="arrow">→</span>
          <span class="snap">
            <template v-if="c.after.error"><span class="err">✕ {{ c.after.error }}</span></template>
            <template v-else><span class="sw" :style="{ background: c.after.css ?? undefined }" />{{ c.after.css }}</template>
          </span>
          <span class="slots" :title="c.slots.join('\n')">
            {{ c.slots.length ? `影响 ${c.slots.length} 个预览位：${c.slots.slice(0, 2).join('；')}${c.slots.length > 2 ? ' …' : ''}` : '（无预览位直接使用）' }}
          </span>
        </div>
      </template>
      <p v-else class="muted no-change">{{ t.label }}模式不受影响</p>
    </div>
  </div>
</template>

<style scoped>
.impact-panel {
  background: #fff8e8;
  border: 1px solid #e8cf90;
  border-radius: 8px;
  padding: 10px 12px;
  margin-bottom: 14px;
}
.impact-head {
  display: flex;
  align-items: center;
  gap: 10px;
}
.spacer {
  flex: 1;
}
.muted {
  color: #999;
  font-size: 12px;
}
.err-count {
  color: #b02020;
  font-size: 12px;
}
.hint {
  font-size: 11px;
  color: #99803a;
  margin: 6px 0 8px;
}
button {
  font-size: 12px;
  padding: 4px 12px;
  border-radius: 6px;
  border: 1px solid #ccc;
  background: #fff;
  cursor: pointer;
}
button.apply {
  background: #2f6fe0;
  border-color: #2f6fe0;
  color: #fff;
}
button.apply:disabled {
  opacity: 0.5;
  cursor: default;
}
.mode-block h4 {
  font-size: 12px;
  margin: 8px 0 4px;
  color: #6b5a20;
}
.no-change {
  margin: 4px 0;
}
.change-row {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 12px;
  padding: 3px 0;
  flex-wrap: wrap;
}
.token {
  font-family: ui-monospace, monospace;
  font-weight: 600;
  min-width: 110px;
}
.snap {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-family: ui-monospace, monospace;
  color: #555;
}
.sw {
  width: 14px;
  height: 14px;
  border-radius: 4px;
  border: 1px solid rgba(0, 0, 0, 0.15);
}
.arrow {
  color: #999;
}
.err {
  color: #b02020;
}
.slots {
  color: #99803a;
  font-size: 11px;
}
</style>
