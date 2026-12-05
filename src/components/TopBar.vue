<script setup lang="ts">
import { computed } from 'vue'
import { feed, reading } from '../store/console'
import { loadScenario, replayCurrent, setSpeed, togglePlay, scenarios } from '../engine/controller'

const statusLabel = computed(() => {
  switch (feed.status) {
    case 'running':
      return '播放中'
    case 'paused':
      return '已暂停'
    case 'finished':
      return '已播完'
    default:
      return '待播放'
  }
})

const playTitle = computed(() => {
  if (feed.status === 'running') return '暂停播放'
  if (feed.status === 'paused') return '继续播放'
  return '重新播放'
})

const speeds = [1, 2, 4]
</script>

<template>
  <header class="topbar">
    <div class="brand">
      <span class="brand-seal">拓</span>
      <div class="brand-text">
        <strong>拓印工序回报台</strong>
        <span>云间拓坊 · 课程演示 · Vue 3 + TypeScript</span>
      </div>
    </div>

    <nav class="scenario-tabs" aria-label="选择回放样例">
      <button
        v-for="s in scenarios"
        :key="s.id"
        class="tab"
        :class="{ active: feed.scenarioId === s.id }"
        :aria-pressed="feed.scenarioId === s.id"
        @click="loadScenario(s.id)"
      >
        <span class="tab-name">{{ s.shortName }}</span>
        <span class="tab-meta">{{ s.eventCount }} 条 · {{ s.lateCount }} 条补到</span>
      </button>
    </nav>

    <div class="transport">
      <span class="status-pill" :class="feed.status">
        <i class="status-led" />
        {{ statusLabel }}
      </span>

      <button class="tb-btn primary" :title="playTitle" :aria-label="playTitle" @click="togglePlay">
        <svg v-if="feed.status === 'running'" width="17" height="17" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
          <rect x="6" y="5" width="4" height="14" rx="1" />
          <rect x="14" y="5" width="4" height="14" rx="1" />
        </svg>
        <svg v-else width="17" height="17" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
          <path d="M8 5.14v13.72a1 1 0 0 0 1.52.86l11-6.86a1 1 0 0 0 0-1.72l-11-6.86A1 1 0 0 0 8 5.14Z" />
        </svg>
      </button>

      <button class="tb-btn" title="从头重新回放当前样例" aria-label="重新回放" @click="replayCurrent">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M3 12a9 9 0 1 0 2.64-6.36" />
          <path d="M3 4v5h5" />
        </svg>
      </button>

      <div class="speed-group" role="group" aria-label="回放速度">
        <button
          v-for="sp in speeds"
          :key="sp"
          class="speed-btn"
          :class="{ active: feed.speed === sp }"
          :aria-pressed="feed.speed === sp"
          @click="setSpeed(sp)"
        >
          {{ sp }}×
        </button>
      </div>

      <button class="help-btn" @click="reading.showHelp = true">
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <rect x="2" y="5" width="20" height="14" rx="2" />
          <path d="M6 9h.01M10 9h.01M14 9h.01M18 9h.01M7 13h10" />
        </svg>
        快捷键
      </button>
    </div>
  </header>
</template>

<style scoped>
.topbar {
  flex: none;
  display: flex;
  align-items: center;
  gap: 18px;
  padding: 10px 18px;
  background:
    radial-gradient(700px 120px at 85% -40%, rgba(181, 64, 44, 0.25), transparent 60%),
    linear-gradient(180deg, #2c261c, #3a3225);
  color: #f0e6cf;
  border-bottom: 3px solid var(--vermilion);
  z-index: 40;
  flex-wrap: wrap;
}
.brand {
  display: flex;
  align-items: center;
  gap: 11px;
  flex: none;
}
.brand-seal {
  width: 40px;
  height: 40px;
  border-radius: 9px;
  display: flex;
  align-items: center;
  justify-content: center;
  font-family: var(--font-serif);
  font-size: 23px;
  font-weight: 800;
  color: #f8ecd2;
  background: linear-gradient(145deg, #c24a33, #8f2d1b);
  box-shadow: inset 0 0 0 1.5px rgba(248, 236, 210, 0.4), 0 3px 10px rgba(0, 0, 0, 0.4);
  transform: rotate(-4deg);
}
.brand-text {
  display: flex;
  flex-direction: column;
  gap: 1px;
}
.brand-text strong {
  font-family: var(--font-serif);
  font-size: 17px;
  font-weight: 700;
  letter-spacing: 0.1em;
}
.brand-text span {
  font-size: 10.5px;
  color: #b6a885;
  letter-spacing: 0.06em;
}

.scenario-tabs {
  display: flex;
  gap: 8px;
  flex: 1 1 auto;
  justify-content: center;
  min-width: 0;
}
.tab {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 2px;
  padding: 7px 14px;
  border-radius: 9px;
  border: 1px solid rgba(240, 230, 207, 0.22);
  background: rgba(255, 255, 255, 0.05);
  color: #d8ccab;
  transition: all 0.16s ease;
  min-width: 168px;
  text-align: left;
}
.tab:hover {
  background: rgba(255, 255, 255, 0.1);
  border-color: rgba(240, 230, 207, 0.45);
  color: #fff4dc;
}
.tab.active {
  background: var(--paper-card);
  border-color: var(--paper-card);
  color: var(--ink);
  box-shadow: 0 6px 18px -8px rgba(0, 0, 0, 0.6);
}
.tab-name {
  font-size: 13.5px;
  font-weight: 800;
  letter-spacing: 0.04em;
}
.tab-meta {
  font-size: 10.5px;
  font-family: var(--font-mono);
  opacity: 0.72;
}
.tab.active .tab-meta {
  color: var(--vermilion-deep);
  opacity: 1;
}

.transport {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: none;
}
.status-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 11.5px;
  font-weight: 700;
  padding: 5px 10px;
  border-radius: 999px;
  border: 1px solid rgba(240, 230, 207, 0.25);
  color: #d8ccab;
  white-space: nowrap;
}
.status-led {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: #b6a885;
}
.status-pill.running .status-led {
  background: #6fd09a;
  animation: soft-pulse 1.2s ease-in-out infinite;
}
.status-pill.paused .status-led {
  background: #e0b45c;
}
.status-pill.finished .status-led {
  background: #8fb8ff;
}
.tb-btn {
  width: 36px;
  height: 36px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border-radius: 9px;
  color: #e8dcc0;
  border: 1px solid rgba(240, 230, 207, 0.25);
  background: rgba(255, 255, 255, 0.06);
  transition: all 0.15s ease;
}
.tb-btn:hover {
  background: rgba(255, 255, 255, 0.14);
  color: #fff6e2;
}
.tb-btn.primary {
  background: linear-gradient(145deg, #c24a33, #96321f);
  border-color: rgba(248, 236, 210, 0.35);
  color: #fdf3e3;
  width: 40px;
  height: 36px;
}
.tb-btn.primary:hover {
  background: linear-gradient(145deg, #d0553c, #a83a25);
}
.speed-group {
  display: inline-flex;
  border: 1px solid rgba(240, 230, 207, 0.25);
  border-radius: 9px;
  overflow: hidden;
}
.speed-btn {
  padding: 7px 9px;
  font-size: 12px;
  font-weight: 700;
  font-family: var(--font-mono);
  color: #d8ccab;
  background: rgba(255, 255, 255, 0.04);
  transition: all 0.14s ease;
}
.speed-btn + .speed-btn {
  border-left: 1px solid rgba(240, 230, 207, 0.18);
}
.speed-btn:hover {
  background: rgba(255, 255, 255, 0.12);
  color: #fff6e2;
}
.speed-btn.active {
  background: var(--paper-card);
  color: var(--vermilion-deep);
}
.help-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 8px 12px;
  border-radius: 9px;
  font-size: 12.5px;
  font-weight: 700;
  color: #e8dcc0;
  border: 1px solid rgba(240, 230, 207, 0.25);
  background: rgba(255, 255, 255, 0.06);
  transition: all 0.15s ease;
}
.help-btn:hover {
  background: rgba(255, 255, 255, 0.14);
  color: #fff6e2;
}

@media (max-width: 1180px) {
  .brand-text span {
    display: none;
  }
  .tab {
    min-width: 140px;
  }
  .status-pill {
    display: none;
  }
}
@media (max-width: 860px) {
  .topbar {
    gap: 10px;
    padding: 8px 12px;
  }
  .scenario-tabs {
    order: 3;
    width: 100%;
    justify-content: stretch;
  }
  .tab {
    flex: 1;
    min-width: 0;
  }
  .help-btn {
    padding: 8px;
  }
  .help-btn::after {
    content: '';
  }
}
</style>
