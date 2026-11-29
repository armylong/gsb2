<script setup lang="ts">
import { useStore } from '../store'

const store = useStore()

const tabs = [
  { id: 'diff', name: '看分支改动' },
  { id: 'merge', name: '合并工作台' },
  { id: 'review', name: '最终对比与确认' },
  { id: 'result', name: '合并结果' },
] as const
</script>

<template>
  <header class="topbar">
    <div class="topbar-row">
      <div class="brand">
        <span class="brand-mark">⇄</span>
        <div>
          <h1>文件合并练习台</h1>
          <p class="brand-sub">内置假仓库 · 段落级三方合并 · 数据只存在本机浏览器</p>
        </div>
      </div>
      <label class="exercise-select">
        <span>切换练习</span>
        <select
          :value="store.currentExerciseId"
          @change="store.selectExercise(($event.target as HTMLSelectElement).value)"
        >
          <option v-for="exItem in store.exercises" :key="exItem.id" :value="exItem.id">{{ exItem.title }}</option>
        </select>
      </label>
    </div>

    <div class="topbar-row meta-row">
      <div class="repo-meta">
        <span class="chip chip-repo">{{ store.currentExercise.repo }}</span>
        <span class="chip chip-file">{{ store.currentExercise.fileName }}</span>
        <span v-if="store.version === 'followup'" class="chip chip-followup">目标分支追加提交后</span>
      </div>
      <div class="merge-stats">
        <span class="stat">自动块 {{ store.stats.autoCount }}</span>
        <span class="stat">冲突 {{ store.stats.total }}</span>
        <span class="stat stat-ok">已解决 {{ store.stats.resolvedCount }}</span>
        <span v-if="store.stats.staleCount" class="stat stat-stale">
          过期待重审 {{ store.stats.staleCount }}
        </span>
        <span v-if="store.stats.unresolvedCount" class="stat stat-warn">
          未解决 {{ store.stats.unresolvedCount }}
        </span>
      </div>
    </div>

    <div class="topbar-row tab-row">
      <nav class="tabs">
        <button
          v-for="tab in tabs"
          :key="tab.id"
          class="tab"
          :class="{ active: store.activeTab === tab.id }"
          @click="store.setTab(tab.id)"
        >
          {{ tab.name }}
          <span v-if="tab.id === 'review' && store.stats.unresolvedCount" class="tab-badge">
            {{ store.stats.unresolvedCount }}
          </span>
        </button>
      </nav>
      <button
        v-if="store.hasFollowup"
        class="followup-toggle"
        :class="{ on: store.useFollowup }"
        @click="store.toggleFollowup()"
      >
        {{ store.useFollowup ? '查看初始版本' : '模拟目标分支追加提交' }}
      </button>
    </div>

    <p v-if="store.useFollowup && store.currentExercise.followup" class="followup-note">
      {{ store.currentExercise.followup.note }}
    </p>
  </header>
</template>
