<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, provide, ref, watch } from 'vue'
import { feed, reading } from '../store/console'
import {
  isFiltered,
  markRead,
  syncFollowByScroll,
  visibleEvents,
} from '../store/navigation'
import { maybeTriggerMidGateFromScroll } from '../engine/controller'
import { keeper } from '../ui/keeper'
import { ReadTrackerImpl, READ_TRACKER_KEY } from '../ui/read-tracker'
import { DAY_BASE } from '../data/generator'
import { fmtDateCN, shichenLabel } from '../utils/format'
import EventCard from './EventCard.vue'
import EmptyState from './EmptyState.vue'
import FollowFab from './FollowFab.vue'

const scroller = ref<HTMLElement | null>(null)

const tracker = new ReadTrackerImpl((id) => markRead(id))
provide(READ_TRACKER_KEY, tracker)

type Row =
  | { kind: 'hour'; key: string; label: string }
  | { kind: 'event'; key: string; id: string }

/** 把事件列表拍平成“时辰分隔条 + 卡片”行，顺序始终按发生时刻 */
const rows = computed<Row[]>(() => {
  const out: Row[] = []
  let lastHour = -1
  for (const ev of visibleEvents.value) {
    const h = new Date(ev.occurredAt).getHours()
    if (h !== lastHour) {
      out.push({ kind: 'hour', key: `hour-${h}`, label: shichenLabel(ev.occurredAt) })
      lastHour = h
    }
    out.push({ kind: 'event', key: ev.id, id: ev.id })
  }
  return out
})

const eventMap = computed(() => new Map(feed.events.map((e) => [e.id, e])))

const statusText = computed(() => {
  switch (feed.status) {
    case 'running':
      return '回放中 · 事件逐批送达'
    case 'paused':
      return '已暂停 · 可上下翻页或继续播放'
    case 'finished':
      return `本样例回放完毕 · 共 ${feed.arrivedCount} 条`
    default:
      return '准备中…'
  }
})

/* ---------------- 滚动事件（rAF 节流） ---------------- */
let scrollRaf = 0
function onScroll() {
  if (scrollRaf) return
  scrollRaf = requestAnimationFrame(() => {
    scrollRaf = 0
    syncFollowByScroll()
    maybeTriggerMidGateFromScroll()
  })
}

/* ---------------- 滚动锚定：数据变更前后成对处理 ---------------- */
// 变更前（DOM 仍旧）抓取锚点
watch(
  () => feed.version,
  () => {
    keeper.capture(reading.selectedId)
  },
  { flush: 'pre' },
)
// 变更后（DOM 已更新）：跟随态钉底，阅读态补偿位移
watch(
  () => feed.version,
  () => {
    if (reading.following) keeper.scrollToBottom(false)
    else keeper.restore()
  },
  { flush: 'post' },
)

/* ---------------- 筛选进出：进入时存位置，解除时回位 ---------------- */
watch(isFiltered, async (filtered, prev) => {
  if (filtered && !prev) {
    const snap = keeper.capture(reading.selectedId)
    if (snap) {
      reading.memory = { anchorId: snap.id, relTop: snap.relTop, selectedId: reading.selectedId }
    }
    return
  }
  if (!filtered && prev) {
    await nextTick()
    // 等待两帧，确保解除筛选后的列表布局完成再按记忆锚点回位
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
    )
    const memory = reading.memory
    if (memory) {
      keeper.placeAt(memory.anchorId, memory.relTop)
      if (memory.selectedId && feed.events.some((e) => e.id === memory.selectedId)) {
        reading.selectedId = memory.selectedId
      }
    }
    reading.memory = null
  }
})

onMounted(() => {
  if (scroller.value) {
    keeper.attach(scroller.value)
    tracker.attachRoot(scroller.value)
  }
})

onBeforeUnmount(() => {
  if (scrollRaf) cancelAnimationFrame(scrollRaf)
  keeper.detach()
  tracker.destroy()
})
</script>

<template>
  <div class="feed-viewport">
    <div
      ref="scroller"
      class="feed-scroll"
      role="feed"
      aria-label="拓印工序事件时间线（按发生时刻排序）"
      @scroll.passive="onScroll"
    >
      <div class="feed-inner">
        <header class="session-banner">
          <span class="sb-seal">拓</span>
          <div class="sb-text">
            <h1>云间拓坊 · 拓印课工序回报</h1>
            <p>{{ fmtDateCN(DAY_BASE) }} ｜ 虚构演示数据 · 迟到条目按发生时刻归位</p>
          </div>
          <div class="sb-stats" aria-live="polite">
            <div class="sb-stat">
              <b class="mono">{{ feed.arrivedCount }}</b>
              <span>已送达</span>
            </div>
            <div class="sb-stat">
              <b class="mono">{{ feed.deliverGroups }}</b>
              <span>送达批次</span>
            </div>
            <div class="sb-stat">
              <b class="mono">{{ feed.revisionCount }}</b>
              <span>更正留痕</span>
            </div>
          </div>
        </header>

        <template v-if="visibleEvents.length > 0">
          <template v-for="row in rows" :key="row.key">
            <div v-if="row.kind === 'hour'" class="hour-divider">
              <span class="hour-line" />
              <span class="hour-label">{{ row.label }}</span>
              <span class="hour-line" />
            </div>
            <EventCard v-else :ev="eventMap.get(row.id)!" />
          </template>

          <div class="end-marker" :class="feed.status">
            <span class="end-dot" :class="{ live: feed.status === 'running' }" />
            {{ statusText }}
          </div>
        </template>

        <EmptyState v-else />
      </div>
    </div>

    <FollowFab />
  </div>
</template>

<style scoped>
.feed-viewport {
  position: relative;
  flex: 1;
  min-height: 0;
  display: flex;
}
.feed-scroll {
  flex: 1;
  min-width: 0;
  overflow-y: auto;
  overflow-x: hidden;
  overscroll-behavior: contain;
  -webkit-overflow-scrolling: touch;
}
.feed-inner {
  padding: 14px 18px 110px;
  max-width: 920px;
  margin: 0 auto;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

/* ---------- 课头横幅 ---------- */
.session-banner {
  display: flex;
  align-items: center;
  gap: 14px;
  padding: 16px 18px;
  margin-bottom: 4px;
  border-radius: 12px;
  background:
    radial-gradient(600px 120px at 100% 0%, rgba(181, 64, 44, 0.08), transparent 60%),
    linear-gradient(135deg, #2f2a20, #433a2c);
  color: #f3ead4;
  box-shadow: var(--shadow-card);
}
.sb-seal {
  width: 46px;
  height: 46px;
  border-radius: 10px;
  display: flex;
  align-items: center;
  justify-content: center;
  font-family: var(--font-serif);
  font-size: 26px;
  font-weight: 800;
  color: #f8ecd2;
  background: linear-gradient(145deg, #c24a33, #8f2d1b);
  box-shadow: inset 0 0 0 1.5px rgba(248, 236, 210, 0.4), 0 4px 12px rgba(0, 0, 0, 0.35);
  transform: rotate(-4deg);
  flex: none;
}
.sb-text {
  min-width: 0;
  flex: 1;
}
.sb-text h1 {
  margin: 0 0 4px;
  font-family: var(--font-serif);
  font-size: 19px;
  font-weight: 700;
  letter-spacing: 0.06em;
}
.sb-text p {
  margin: 0;
  font-size: 12px;
  color: #cdbf9c;
  letter-spacing: 0.02em;
}
.sb-stats {
  display: flex;
  gap: 18px;
  flex: none;
}
.sb-stat {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 2px;
}
.sb-stat b {
  font-size: 20px;
  color: #f6e7c8;
  line-height: 1.1;
}
.sb-stat span {
  font-size: 11px;
  color: #b3a582;
}

/* ---------- 时辰分隔 ---------- */
.hour-divider {
  display: flex;
  align-items: center;
  gap: 12px;
  margin: 14px 2px 2px;
}
.hour-line {
  flex: 1;
  height: 1px;
  background: linear-gradient(90deg, transparent, var(--line-strong));
}
.hour-divider .hour-line:last-child {
  background: linear-gradient(90deg, var(--line-strong), transparent);
}
.hour-label {
  flex: none;
  font-family: var(--font-serif);
  font-size: 12.5px;
  font-weight: 700;
  color: var(--ink-faint);
  letter-spacing: 0.18em;
  padding: 3px 12px;
  border: 1px solid var(--line);
  border-radius: 999px;
  background: rgba(244, 238, 221, 0.8);
}

/* ---------- 末端标记 ---------- */
.end-marker {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  margin: 18px 0 4px;
  font-size: 12.5px;
  color: var(--ink-faint);
  letter-spacing: 0.05em;
}
.end-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--line-strong);
}
.end-dot.live {
  background: var(--pine);
  animation: soft-pulse 1.2s ease-in-out infinite;
}
.end-marker.finished {
  color: var(--pine);
  font-weight: 600;
}
.end-marker.paused {
  color: var(--ochre);
  font-weight: 600;
}

@media (max-width: 900px) {
  .session-banner {
    flex-wrap: wrap;
  }
  .sb-stats {
    width: 100%;
    justify-content: space-around;
    border-top: 1px solid rgba(243, 234, 212, 0.18);
    padding-top: 10px;
  }
}
</style>
