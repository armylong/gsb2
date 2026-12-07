<script setup lang="ts">
import { catalogStore } from './stores/catalog'
import DevConsole from './components/DevConsole.vue'
import GuideModal from './components/GuideModal.vue'

const store = catalogStore
</script>

<template>
  <header class="topbar">
    <div class="topbar-inner">
      <RouterLink to="/" class="brand" data-testid="brand-home" aria-label="回到图鉴列表首页">
        <span class="brand-mark" aria-hidden="true">鉴</span>
        <span class="brand-text">
          <strong>虚构标本图鉴 · 分批加载与返回定位</strong>
          <small>Vue 3 + TypeScript · 300 条本地虚构标本 · 返回以记录为准</small>
        </span>
      </RouterLink>
      <div class="top-actions">
        <button type="button" class="btn" data-testid="guide-open" @click="store.toggleGuide(true)">
          <span class="dot" style="background: var(--teal)"></span>
          试用步骤
        </button>
        <button type="button" class="btn btn-primary" data-testid="console-open" @click="store.toggleConsole(true)">
          演练台
        </button>
      </div>
    </div>
  </header>

  <RouterView />

  <DevConsole />
  <GuideModal />
</template>
