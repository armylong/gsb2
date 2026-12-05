<script setup lang="ts">
import { onBeforeUnmount, onMounted } from 'vue'
import TopBar from './components/TopBar.vue'
import FilterToolbar from './components/FilterToolbar.vue'
import JumpBar from './components/JumpBar.vue'
import EventFeed from './components/EventFeed.vue'
import RightRail from './components/RightRail.vue'
import ShortcutsModal from './components/ShortcutsModal.vue'
import Toasts from './components/Toasts.vue'
import { installGlobalKeys, loadScenario, uninstallGlobalKeys } from './engine/controller'

onMounted(() => {
  installGlobalKeys()
  // 默认载入样例一并自动播放；EventFeed 子组件已挂载，keeper 已绑定滚动容器
  loadScenario('steady', true)
})

onBeforeUnmount(() => {
  uninstallGlobalKeys()
})
</script>

<template>
  <div class="app-shell">
    <TopBar />
    <main class="workspace">
      <section class="feed-pane" aria-label="工序事件时间线区">
        <FilterToolbar />
        <JumpBar />
        <EventFeed />
      </section>
      <aside class="rail" aria-label="样例控制与新条/更正列表">
        <RightRail />
      </aside>
    </main>
    <ShortcutsModal />
    <Toasts />
  </div>
</template>

<style scoped>
.app-shell {
  height: 100dvh;
  display: flex;
  flex-direction: column;
  min-height: 0;
}
.workspace {
  flex: 1;
  min-height: 0;
  display: grid;
  grid-template-columns: minmax(0, 1fr) 350px;
}
.feed-pane {
  display: flex;
  flex-direction: column;
  min-height: 0;
  min-width: 0;
  border-right: 1px solid var(--line-strong);
  background:
    radial-gradient(1000px 480px at 50% -10%, rgba(255, 255, 255, 0.5), transparent 60%),
    var(--paper);
}
.rail {
  min-height: 0;
  overflow-y: auto;
  padding: 14px;
  display: flex;
  flex-direction: column;
  gap: 14px;
  background:
    linear-gradient(180deg, #efe7d0, #e9dfc4);
}

@media (max-width: 1100px) {
  .workspace {
    grid-template-columns: minmax(0, 1fr) 300px;
  }
  .rail {
    padding: 10px;
    gap: 10px;
  }
}

/* 窄屏：隐藏右栏（新条跳转条与键盘提示仍在主区），保证时间线可用 */
@media (max-width: 900px) {
  .workspace {
    grid-template-columns: minmax(0, 1fr);
  }
  .rail {
    display: none;
  }
}
</style>
