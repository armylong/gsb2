<script setup lang="ts">
import { computed } from 'vue'
import { PROCESSES } from '../data/processes'
import { feed, reading } from '../store/console'
import {
  abnormalCount,
  clearFilters,
  isFiltered,
  setProcessFilter,
  toggleAbnormalOnly,
  visibleEvents,
} from '../store/navigation'

const matchCount = computed(() => visibleEvents.value.length)
const totalCount = computed(() => feed.events.length)
</script>

<template>
  <div class="filter-bar" role="search" aria-label="工序筛选">
    <div class="chips" role="group" aria-label="按工序筛选">
      <button
        class="chip"
        :class="{ active: reading.processFilter === 'all' }"
        :aria-pressed="reading.processFilter === 'all'"
        @click="setProcessFilter('all')"
      >
        全部工序
      </button>
      <button
        v-for="p in PROCESSES"
        :key="p.key"
        class="chip chip-proc"
        :class="{ active: reading.processFilter === p.key }"
        :aria-pressed="reading.processFilter === p.key"
        :title="`只看「${p.name}」`"
        @click="setProcessFilter(p.key)"
      >
        <span class="chip-glyph" :style="{ background: p.color }">{{ p.glyph }}</span>
        {{ p.name }}
      </button>
    </div>

    <div class="filter-right">
      <button
        class="abn-toggle"
        :class="{ on: reading.abnormalOnly }"
        role="switch"
        :aria-checked="reading.abnormalOnly"
        @click="toggleAbnormalOnly"
      >
        <span class="switch-track"><span class="switch-thumb" /></span>
        只看异常
        <span class="abn-count">{{ abnormalCount }}</span>
      </button>

      <span class="match-count" :class="{ filtering: isFiltered }">
        匹配 <b class="mono">{{ matchCount }}</b>
        <span class="count-total">/ {{ totalCount }}</span>
      </span>

      <button v-if="isFiltered" class="btn btn-ghost clear-btn" @click="clearFilters">
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M18 6 6 18" />
          <path d="m6 6 12 12" />
        </svg>
        清除筛选
        <kbd>Esc</kbd>
      </button>
    </div>
  </div>
</template>

<style scoped>
.filter-bar {
  flex: none;
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 9px 16px;
  background: linear-gradient(180deg, #f1e9d4, #ece2c8);
  border-bottom: 1px solid var(--line-strong);
  z-index: 15;
  flex-wrap: wrap;
}
.chips {
  display: flex;
  align-items: center;
  gap: 6px;
  overflow-x: auto;
  scrollbar-width: none;
  flex: 1 1 auto;
  min-width: 0;
  padding: 2px 1px;
}
.chips::-webkit-scrollbar {
  display: none;
}
.chip {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 12.5px;
  font-weight: 600;
  color: var(--ink-soft);
  background: rgba(255, 255, 255, 0.55);
  border: 1px solid var(--line-strong);
  border-radius: 999px;
  padding: 5px 12px;
  transition: all 0.14s ease;
}
.chip:hover {
  border-color: var(--ink-faint);
  color: var(--ink);
  background: #fff;
}
.chip.active {
  background: var(--ink);
  border-color: var(--ink);
  color: #f4eedd;
  box-shadow: 0 3px 8px -3px rgba(42, 37, 28, 0.6);
}
.chip-glyph {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 17px;
  height: 17px;
  border-radius: 5px;
  color: #fbf3df;
  font-family: var(--font-serif);
  font-size: 10.5px;
  font-weight: 700;
}
.chip.active .chip-glyph {
  box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.3);
}

.filter-right {
  display: flex;
  align-items: center;
  gap: 10px;
  flex: none;
  flex-wrap: wrap;
}
.abn-toggle {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  font-size: 12.5px;
  font-weight: 700;
  color: var(--ink-soft);
  padding: 4px 4px 4px 6px;
  border-radius: 999px;
}
.abn-toggle:hover {
  color: var(--ink);
}
.switch-track {
  width: 34px;
  height: 19px;
  border-radius: 999px;
  background: #c9bd99;
  position: relative;
  transition: background-color 0.18s ease;
  flex: none;
}
.switch-thumb {
  position: absolute;
  top: 2px;
  left: 2px;
  width: 15px;
  height: 15px;
  border-radius: 50%;
  background: #fffdf6;
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.3);
  transition: transform 0.18s ease;
}
.abn-toggle.on .switch-track {
  background: var(--vermilion);
}
.abn-toggle.on .switch-thumb {
  transform: translateX(15px);
}
.abn-count {
  min-width: 20px;
  height: 18px;
  padding: 0 5px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 800;
  font-family: var(--font-mono);
  background: var(--vermilion-soft);
  color: var(--vermilion-deep);
}
.match-count {
  font-size: 12px;
  color: var(--ink-faint);
  white-space: nowrap;
}
.match-count b {
  font-size: 13.5px;
  color: var(--ink);
}
.match-count.filtering b {
  color: var(--vermilion-deep);
}
.count-total {
  font-family: var(--font-mono);
  font-size: 11.5px;
}
.clear-btn {
  padding: 5px 10px;
  font-size: 12px;
}
.clear-btn kbd {
  font-family: var(--font-mono);
  font-size: 10px;
  background: rgba(42, 37, 28, 0.08);
  border-radius: 4px;
  padding: 1px 5px;
  margin-left: 2px;
}
</style>
