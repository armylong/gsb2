<script setup lang="ts">
import { computed } from 'vue'
import { RouterLink, RouterView } from 'vue-router'
import { netState, setOffline } from './mock/network'
import { allSaved, refreshSaved } from './offline/store'

const offlineCount = computed(() => allSaved().filter((r) => r.complete).length)
const partialCount = computed(() => allSaved().filter((r) => !r.complete).length)

function toggleOffline() {
  setOffline(!netState.offline)
}
</script>

<template>
  <header class="topbar">
    <div class="container topbar-inner">
      <RouterLink to="/" class="brand">🧺 洗衣房离线说明站 <span class="demo-tag">演示</span></RouterLink>
      <nav class="nav">
        <RouterLink to="/">资料列表</RouterLink>
        <RouterLink to="/storage">本地存储</RouterLink>
        <RouterLink to="/demo">演示台</RouterLink>
      </nav>
      <div class="netbox" :class="{ offline: netState.offline }">
        <span class="dot" />
        <span>{{ netState.offline ? '离线模式' : '在线' }}</span>
        <button class="ghost" @click="toggleOffline">
          {{ netState.offline ? '恢复网络' : '关掉网络' }}
        </button>
      </div>
    </div>
  </header>

  <div class="container">
    <p v-if="allSaved().length" class="muted storage-line">
      本地已备：完整 {{ offlineCount }} 份、不完整 {{ partialCount }} 份（
      <RouterLink to="/storage">管理 / 清理</RouterLink>）
    </p>
    <RouterView @saved-changed="refreshSaved" />
  </div>
</template>

<style scoped>
.topbar {
  background: #fff;
  border-bottom: 1px solid var(--line);
  margin-bottom: 22px;
}

.topbar-inner {
  display: flex;
  align-items: center;
  gap: 18px;
  padding-top: 12px;
  padding-bottom: 12px;
  flex-wrap: wrap;
}

.brand {
  font-weight: 800;
  font-size: 17px;
  color: var(--ink);
}

.demo-tag {
  font-size: 11px;
  background: var(--gray-soft);
  color: var(--muted);
  border-radius: 999px;
  padding: 1px 8px;
  font-weight: 600;
}

.nav {
  display: flex;
  gap: 14px;
}

.nav a.router-link-active {
  color: var(--brand);
  font-weight: 700;
}

.netbox {
  margin-left: auto;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  border: 1px solid var(--line);
  border-radius: 999px;
  padding: 4px 8px 4px 12px;
  background: var(--green-soft);
  color: var(--green);
  font-weight: 600;
  font-size: 13.5px;
}

.netbox.offline {
  background: var(--red-soft);
  color: var(--red);
}

.dot {
  width: 9px;
  height: 9px;
  border-radius: 50%;
  background: currentColor;
}

.storage-line {
  margin: -6px 0 14px;
  font-size: 13.5px;
}
</style>
