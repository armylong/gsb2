<script setup lang="ts">
import { computed } from 'vue'
import { away, reading } from '../store/console'
import {
  awayNewEvents,
  jumpNew,
  markAllAwayRead,
  unreadLateCount,
  unreadNewEvents,
} from '../store/navigation'

const hasAway = computed(() => away.newIds.length > 0)
const unread = computed(() => unreadNewEvents.value.length)
const lateUnread = computed(() => unreadLateCount.value)

/** 当前选中卡在完整到达队列中的位置（用于 第 x/y 展示） */
const queuePos = computed(() => {
  const idx = awayNewEvents.value.findIndex((e) => e.id === reading.selectedId)
  return idx === -1 ? null : idx + 1
})
</script>

<template>
  <div v-if="hasAway" class="jump-bar" :class="{ active: unread > 0 }" role="region" aria-label="走开期间新到条目跳转">
    <div class="jb-left">
      <span class="jb-icon" aria-hidden="true">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
          <path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9" />
          <path d="M10.3 21a1.94 1.94 0 0 0 3.4 0" />
        </svg>
        <i v-if="unread > 0" class="jb-ping" />
      </span>
      <div class="jb-text">
        <strong>
          离开期间新到 <span class="mono">{{ away.newIds.length }}</span> 条
          <template v-if="unread > 0">，待看 <span class="mono jb-unread-num">{{ unread }}</span> 条</template>
          <template v-else>，均已浏览</template>
        </strong>
        <span class="jb-sub">
          <template v-if="unread > 0">
            含 <b class="late-num">{{ lateUnread }}</b> 条补到归位 · 按送达顺序依次跳转
          </template>
          <template v-else>标记已按你真正看过的卡片更新</template>
        </span>
      </div>
    </div>

    <div class="jb-actions">
      <span class="jb-pos mono">
        <template v-if="queuePos">{{ queuePos }} / {{ away.newIds.length }}</template>
        <template v-else>{{ away.newIds.length }} 条新到</template>
      </span>
      <button class="btn btn-ghost jb-btn" :disabled="!hasAway" title="上一条新事件（Shift+N）" @click="jumpNew(-1)">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="m15 18-6-6 6-6" />
        </svg>
        上一条
      </button>
      <button class="btn btn-vermilion jb-btn" :disabled="!hasAway" title="下一条新事件（N）" @click="jumpNew(1)">
        下一条新事件
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="m9 18 6-6-6-6" />
        </svg>
      </button>
      <button class="jb-readall" :disabled="unread === 0" title="把走开期间的新条目全部标记为已读" @click="markAllAwayRead">
        全部已读
      </button>
    </div>
  </div>
</template>

<style scoped>
.jump-bar {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 8px 16px;
  background: #f3ead2;
  border-bottom: 1px solid var(--line);
  font-size: 13px;
  transition: background-color 0.25s ease;
}
.jump-bar.active {
  background: linear-gradient(90deg, #f7e3d6, #f6ecd2 55%, #f3ead2);
  border-bottom-color: #e0b9a4;
}
.jb-left {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}
.jb-icon {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  border-radius: 9px;
  background: var(--vermilion);
  color: #fdf3e3;
  flex: none;
  box-shadow: 0 3px 8px -2px rgba(160, 54, 34, 0.5);
}
.jb-ping {
  position: absolute;
  top: -2px;
  right: -2px;
  width: 9px;
  height: 9px;
  border-radius: 50%;
  background: #ffd9a8;
  border: 1.5px solid var(--vermilion-deep);
  animation: soft-pulse 1.4s ease-in-out infinite;
}
.jb-text {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
}
.jb-text strong {
  font-size: 13px;
  color: var(--ink);
  font-weight: 700;
}
.jb-unread-num {
  color: var(--vermilion-deep);
  font-size: 15px;
}
.jb-sub {
  font-size: 11.5px;
  color: var(--ink-faint);
}
.late-num {
  color: var(--vermilion-deep);
}
.jb-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: none;
}
.jb-pos {
  font-size: 12px;
  font-weight: 700;
  color: var(--ink-soft);
  background: rgba(255, 255, 255, 0.65);
  border: 1px solid var(--line);
  border-radius: 999px;
  padding: 3px 10px;
}
.jb-btn {
  padding: 6px 12px;
  font-size: 12.5px;
}
.jb-readall {
  font-size: 12px;
  color: var(--ink-faint);
  text-decoration: underline;
  text-underline-offset: 3px;
  padding: 4px 2px;
}
.jb-readall:hover:not(:disabled) {
  color: var(--ink);
}
@media (max-width: 1100px) {
  .jb-sub {
    display: none;
  }
}
</style>
