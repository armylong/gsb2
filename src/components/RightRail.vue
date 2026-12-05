<script setup lang="ts">
import { computed } from 'vue'
import { away, feed } from '../store/console'
import {
  awayNewEvents,
  correctionFeed,
  jumpToEvent,
  locateCorrection,
  unreadNewEvents,
} from '../store/navigation'
import { releaseMidGate, scenarios } from '../engine/controller'
import { PROCESS_MAP } from '../data/processes'
import { fmtClock, fmtDateTime } from '../utils/format'

const scenario = computed(() => scenarios.find((s) => s.id === feed.scenarioId) ?? scenarios[0])
const progress = computed(() =>
  feed.totalCues === 0 ? 0 : Math.min(100, Math.round((feed.firedCues / feed.totalCues) * 100)),
)
const showGateButton = computed(
  () => feed.scenarioId === 'midbackfill' && feed.gateArmed && !feed.gateFired,
)
const gateDone = computed(() => feed.scenarioId === 'midbackfill' && feed.gateFired)
</script>

<template>
  <!-- 样例说明与进度 -->
  <section class="rail-card scenario-card">
    <header class="rail-head">
      <span class="rail-seal">样</span>
      <h2>{{ scenario.name }}</h2>
    </header>
    <p class="scenario-desc">{{ scenario.description }}</p>

    <div class="progress-row">
      <div class="progress-track">
        <div class="progress-fill" :style="{ width: `${progress}%` }" />
      </div>
      <span class="progress-mono mono">{{ feed.firedCues }}/{{ feed.totalCues }} 节拍</span>
    </div>

    <div class="scenario-meta">
      <span><b class="mono">{{ scenario.eventCount }}</b> 条事件</span>
      <span><b class="mono">{{ scenario.lateCount }}</b> 条补到</span>
      <span><b class="mono">{{ scenario.correctionCount }}</b> 次更正</span>
    </div>

    <button
      v-if="showGateButton"
      class="btn btn-vermilion gate-btn"
      @click="releaseMidGate(true)"
    >
      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path d="M12 20V10" />
        <path d="m18 14-6-6-6 6" />
      </svg>
      模拟翻到中段 · 触发连续补录
    </button>
    <p v-else-if="gateDone" class="gate-done">
      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path d="M20 6 9 17l-5-5" />
      </svg>
      中段补录已触发，补旧条目与更正已在时间线中
    </p>
    <p v-else-if="feed.scenarioId === 'midbackfill'" class="gate-hint">
      播放到中段触发点后，向上翻到列表中间即可自动触发；也可用上方按钮演示。
    </p>
  </section>

  <!-- 走开期间新条队列 -->
  <section class="rail-card">
    <header class="rail-head">
      <span class="rail-seal seal-red">新</span>
      <h2>走开期间的新条</h2>
      <span class="rail-count">{{ unreadNewEvents.length }} 未读 / 共 {{ awayNewEvents.length }} 条</span>
    </header>
    <p v-if="awayNewEvents.length === 0" class="rail-empty">
      还没有离开底部期间到达的条目。<br />向上翻读旧段落，新到的事件会记在这里。
    </p>
    <ul v-else class="queue-list">
      <li v-for="ev in awayNewEvents" :key="ev.id">
        <button
          class="queue-item"
          :class="{ unread: !away.read[ev.id] }"
          @click="jumpToEvent(ev.id)"
        >
          <span class="q-time mono">{{ fmtClock(ev.occurredAt) }}</span>
          <span class="q-main">
            <span class="q-title">{{ ev.title }}</span>
            <span class="q-tags">
              <span class="q-proc" :style="{ color: PROCESS_MAP[ev.process].color }">
                {{ PROCESS_MAP[ev.process].name }}
              </span>
              <span v-if="ev.late" class="q-late">补到</span>
              <span v-if="!away.read[ev.id]" class="q-unread">未读</span>
            </span>
          </span>
          <svg class="q-go" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="m9 18 6-6-6-6" />
          </svg>
        </button>
      </li>
    </ul>
  </section>

  <!-- 更正动态 -->
  <section class="rail-card">
    <header class="rail-head">
      <span class="rail-seal seal-ochre">改</span>
      <h2>更正动态</h2>
      <span class="rail-count">{{ correctionFeed.length }} 条记录</span>
    </header>
    <p v-if="correctionFeed.length === 0" class="rail-empty">
      旧条目被更正时，会在这里出现，并在原卡片内保留变更前后内容。
    </p>
    <ul v-else class="rev-feed">
      <li v-for="item in correctionFeed" :key="item.rev.id">
        <button class="rev-feed-item" @click="locateCorrection(item.ev.id)">
          <span class="rf-time mono">{{ fmtDateTime(item.rev.at) }}</span>
          <span class="rf-title">{{ item.ev.title }}</span>
          <span class="rf-change">
            {{ item.rev.changes[0]?.label }}：
            <del>{{ item.rev.changes[0]?.before }}</del>
            →
            <b>{{ item.rev.changes[0]?.after }}</b>
          </span>
          <span class="rf-go">定位原卡片 →</span>
        </button>
      </li>
    </ul>
  </section>

  <!-- 快捷键说明（精简） -->
  <section class="rail-card shortcuts-mini">
    <header class="rail-head">
      <span class="rail-seal seal-ink">键</span>
      <h2>键盘速查</h2>
    </header>
    <ul class="key-list">
      <li><kbd>↑</kbd><kbd>↓</kbd> 上下移动选中条目</li>
      <li><kbd>N</kbd> / <kbd>Shift+N</kbd> 跳到下 / 上一条新事件</li>
      <li><kbd>Enter</kbd> 展开 / 收起选中条目</li>
      <li><kbd>F</kbd> 开关底部跟随</li>
      <li><kbd>Esc</kbd> 清除筛选并回到原位置</li>
      <li><kbd>?</kbd> 打开完整快捷键说明</li>
    </ul>
  </section>
</template>

<style scoped>
.rail-card {
  background: var(--paper-card);
  border: 1px solid var(--line);
  border-radius: 12px;
  box-shadow: var(--shadow-card);
  padding: 14px 15px;
}
.rail-head {
  display: flex;
  align-items: center;
  gap: 9px;
  margin-bottom: 10px;
}
.rail-head h2 {
  margin: 0;
  font-family: var(--font-serif);
  font-size: 15px;
  font-weight: 800;
  letter-spacing: 0.05em;
  flex: 1;
  min-width: 0;
}
.rail-seal {
  width: 26px;
  height: 26px;
  border-radius: 7px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-family: var(--font-serif);
  font-size: 14px;
  font-weight: 800;
  color: #f8ecd2;
  background: linear-gradient(145deg, #4a4233, #2c261c);
  flex: none;
}
.rail-seal.seal-red {
  background: linear-gradient(145deg, #c24a33, #96321f);
}
.rail-seal.seal-ochre {
  background: linear-gradient(145deg, #c99a44, #96681c);
}
.rail-count {
  font-size: 11px;
  color: var(--ink-faint);
  font-family: var(--font-mono);
  white-space: nowrap;
}
.scenario-desc {
  margin: 0 0 12px;
  font-size: 12.5px;
  line-height: 1.8;
  color: var(--ink-soft);
}
.progress-row {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-bottom: 10px;
}
.progress-track {
  flex: 1;
  height: 7px;
  border-radius: 999px;
  background: #e7ddc2;
  overflow: hidden;
}
.progress-fill {
  height: 100%;
  border-radius: 999px;
  background: linear-gradient(90deg, #b07d2b, #c24a33);
  transition: width 0.3s ease;
}
.progress-mono {
  font-size: 11px;
  color: var(--ink-faint);
  white-space: nowrap;
}
.scenario-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 6px 14px;
  font-size: 12px;
  color: var(--ink-soft);
  margin-bottom: 12px;
}
.scenario-meta b {
  color: var(--vermilion-deep);
  font-size: 14px;
}
.gate-btn {
  width: 100%;
  padding: 10px;
  font-size: 13px;
}
.gate-hint,
.gate-done {
  margin: 0;
  font-size: 12px;
  line-height: 1.7;
  color: var(--ink-faint);
  display: flex;
  gap: 6px;
  align-items: flex-start;
}
.gate-done {
  color: var(--pine);
  font-weight: 600;
}
.gate-done svg {
  flex: none;
  margin-top: 2px;
}
.rail-empty {
  margin: 0;
  font-size: 12px;
  line-height: 1.8;
  color: var(--ink-faint);
  padding: 6px 2px;
}
.queue-list,
.rev-feed,
.key-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.queue-item {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 9px;
  text-align: left;
  padding: 8px 9px;
  border-radius: 9px;
  border: 1px solid transparent;
  background: rgba(42, 37, 28, 0.035);
  transition: background-color 0.14s ease, border-color 0.14s ease;
}
.queue-item:hover {
  background: #fff;
  border-color: var(--line-strong);
}
.queue-item.unread {
  background: linear-gradient(90deg, rgba(181, 64, 44, 0.09), rgba(42, 37, 28, 0.03));
  border-color: rgba(181, 64, 44, 0.25);
}
.q-time {
  flex: none;
  font-size: 11.5px;
  font-weight: 700;
  color: var(--ink-faint);
  width: 52px;
}
.q-main {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.q-title {
  font-size: 12.5px;
  font-weight: 700;
  color: var(--ink);
  line-height: 1.4;
  overflow: hidden;
  text-overflow: ellipsis;
  display: -webkit-box;
  -webkit-line-clamp: 1;
  -webkit-box-orient: vertical;
}
.q-tags {
  display: flex;
  align-items: center;
  gap: 5px;
  flex-wrap: wrap;
}
.q-proc {
  font-size: 10.5px;
  font-weight: 700;
}
.q-late {
  font-size: 10px;
  font-weight: 800;
  color: var(--vermilion-deep);
  border: 1px solid var(--vermilion);
  border-radius: 4px;
  padding: 0 4px;
  transform: rotate(-3deg);
}
.q-unread {
  font-size: 10px;
  font-weight: 800;
  color: #fff;
  background: var(--vermilion);
  border-radius: 4px;
  padding: 1px 5px;
}
.q-go {
  flex: none;
  color: var(--ink-faint);
}
.queue-item:hover .q-go {
  color: var(--vermilion);
}

.rev-feed-item {
  width: 100%;
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 3px;
  text-align: left;
  padding: 9px 10px;
  border-radius: 9px;
  border: 1px solid var(--line);
  background: linear-gradient(180deg, #fdf8ea, #f8f1dd);
  transition: border-color 0.14s ease, transform 0.14s ease;
}
.rev-feed-item:hover {
  border-color: var(--ochre);
  transform: translateX(2px);
}
.rf-time {
  font-size: 10.5px;
  color: var(--ink-faint);
}
.rf-title {
  font-size: 12.5px;
  font-weight: 700;
  color: var(--ink);
  line-height: 1.45;
}
.rf-change {
  font-size: 11.5px;
  color: var(--ink-soft);
  line-height: 1.5;
}
.rf-change del {
  color: #a33a28;
}
.rf-change b {
  color: var(--pine);
}
.rf-go {
  font-size: 11px;
  font-weight: 700;
  color: var(--ochre);
}

.key-list li {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--ink-soft);
  padding: 2px 0;
}
.key-list kbd {
  font-family: var(--font-mono);
  font-size: 10.5px;
  background: #fff;
  border: 1px solid var(--line-strong);
  border-bottom-width: 2px;
  border-radius: 5px;
  padding: 1px 6px;
  color: var(--ink);
  min-width: 22px;
  text-align: center;
  display: inline-block;
}
</style>
