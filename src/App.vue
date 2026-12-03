<script setup lang="ts">
import { computed } from 'vue'
import { board, type Tab } from './state/board'
import ViewDress from './views/ViewDress.vue'
import ViewChange from './views/ViewChange.vue'
import ViewCompare from './views/ViewCompare.vue'
import ViewRehearse from './views/ViewRehearse.vue'

const tabs: { key: Tab; label: string; hint: string }[] = [
  { key: 'dress', label: '试装', hint: '判断能不能穿' },
  { key: 'change', label: '换装', hint: '前后两套预演' },
  { key: 'compare', label: '并排', hint: '两套方案比差别' },
  { key: 'rehearse', label: '连排', hint: '三段增量重算' },
]

const activeTab = computed({
  get: () => board.state.activeTab,
  set: (v: Tab) => {
    board.state.activeTab = v
  },
})

const confirmSummary = computed(() => {
  const list = board.confirmations.value
  const stale = list.filter((c) => c.status === 'stale')
  const ok = list.filter((c) => c.status === 'ok')
  return { stale: stale.length, ok: ok.length, total: list.length }
})
</script>

<template>
  <div class="app-shell">
    <header class="masthead">
      <div>
        <div class="masthead__title">
          衣箱 · 速换板
          <small>COSTUME QUICK-CHANGE</small>
        </div>
        <p class="masthead__brief">
          {{ board.show.title }} — {{ board.show.brief }}
        </p>
      </div>
      <nav class="tabbar" role="tablist">
        <button
          v-for="tab in tabs"
          :key="tab.key"
          role="tab"
          type="button"
          :aria-selected="activeTab === tab.key"
          @click="activeTab = tab.key"
        >
          {{ tab.label }}
          <span class="tabhint">{{ tab.hint }}</span>
        </button>
      </nav>
    </header>

    <div v-if="confirmSummary.stale" class="banner">
      <span class="chip chip--danger">{{ confirmSummary.stale }} 段确认已过期</span>
      <span>有改动波及了已确认的段，去「连排」复核后再重新确认。</span>
    </div>

    <main>
      <ViewDress v-if="activeTab === 'dress'" />
      <ViewChange v-else-if="activeTab === 'change'" />
      <ViewCompare v-else-if="activeTab === 'compare'" />
      <ViewRehearse v-else />
    </main>

    <footer class="foot">
      <span>本地草稿自动保存在此浏览器</span>
      <span class="foot__sep">·</span>
      <span>已确认 {{ confirmSummary.ok }}/{{ confirmSummary.total }} 段</span>
      <span class="foot__sep">·</span>
      <span>样例衣物均为虚构</span>
    </footer>
  </div>
</template>

<style scoped>
.tabhint {
  font-size: 10px;
  color: var(--ink-faint);
  margin-left: 6px;
  letter-spacing: 0;
}

.tabbar button[aria-selected="true"] .tabhint {
  color: var(--ink-soft);
}

.banner {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 9px 14px;
  border-radius: 10px;
  border: 1px dashed #d8b2ac;
  background: #fbf1ee;
  font-size: 12.5px;
  color: var(--danger);
  margin-bottom: 18px;
}

.foot {
  display: flex;
  gap: 8px;
  align-items: center;
  margin-top: 40px;
  padding-top: 16px;
  border-top: 1px solid var(--line-soft);
  font-size: 11.5px;
  color: var(--ink-faint);
  flex-wrap: wrap;
}

.foot__sep {
  color: var(--line);
}

@media (max-width: 760px) {
  .tabhint {
    display: none;
  }
  .tabbar {
    width: 100%;
    justify-content: space-between;
  }
  .tabbar button {
    padding: 8px 12px;
    flex: 1;
  }
  .masthead {
    align-items: flex-start;
  }
}
</style>
