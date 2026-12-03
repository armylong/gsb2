<script setup lang="ts">
import type { LogEntry } from '../lib/useCounter';

defineProps<{ logs: LogEntry[] }>();
</script>

<template>
  <section class="panel log-panel">
    <h2>操作与进位/借位记录</h2>
    <p v-if="logs.length === 0" class="empty">还没有操作。试试拖动主轮或纸带、按键移动、输入距离。</p>
    <ul v-else class="log-list">
      <li v-for="l in logs" :key="l.id" :class="['log-item', l.kind]">
        <div class="log-head">
          <span class="log-time">{{ l.time }}</span>
          <span class="log-text">{{ l.text }}</span>
        </div>
        <pre v-if="l.detail" class="log-detail">{{ l.detail }}</pre>
      </li>
    </ul>
  </section>
</template>

<style scoped>
.panel {
  background: #fffdf6;
  border: 1px solid #d8d1bd;
  border-radius: 12px;
  padding: 14px 16px;
}
h2 {
  font-size: 13px;
  color: #8a8170;
  margin: 0 0 8px;
  font-weight: 700;
  letter-spacing: 0.04em;
}
.empty {
  font-size: 12px;
  color: #9a927f;
  margin: 0;
}
.log-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 6px;
  max-height: 360px;
  overflow-y: auto;
}
.log-item {
  border-radius: 8px;
  padding: 6px 10px;
  font-size: 12px;
  border: 1px solid #e6dfcc;
  background: #faf6ea;
}
.log-item.move {
  border-left: 3px solid #2a9d8f;
}
.log-item.zero {
  border-left: 3px solid #7b5ea7;
  background: #f5f1fa;
}
.log-item.info {
  border-left: 3px solid #4a7ba6;
}
.log-item.warn {
  border-left: 3px solid #c0392b;
  background: #fdf0ee;
}
.log-head {
  display: flex;
  gap: 8px;
  align-items: baseline;
}
.log-time {
  color: #9a927f;
  font-family: ui-monospace, monospace;
  font-size: 11px;
  flex-shrink: 0;
}
.log-text {
  color: #3d3830;
  line-height: 1.5;
}
.log-detail {
  margin: 4px 0 0;
  font-family: ui-monospace, "SF Mono", monospace;
  font-size: 11px;
  color: #6b6455;
  white-space: pre-wrap;
  line-height: 1.5;
}
</style>
