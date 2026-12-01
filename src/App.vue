<script setup lang="ts">
import { computed, onMounted, onUnmounted } from 'vue'
import { store } from './store/review'
import TopBar from './components/TopBar.vue'
import ScenarioGuide from './components/ScenarioGuide.vue'
import LaneOverview from './components/LaneOverview.vue'
import LaneCard from './components/LaneCard.vue'
import RawSignalPanel from './components/RawSignalPanel.vue'
import OperationLogPanel from './components/OperationLogPanel.vue'
import NodeDrawer from './components/NodeDrawer.vue'
import AddSupplementDialog from './components/AddSupplementDialog.vue'
import ReassignDialog from './components/ReassignDialog.vue'
import ToastHost from './components/ToastHost.vue'
import Icon from './components/Icon.vue'

const raceId = computed(() => store.activeRaceId.value)
const session = computed(() => store.activeSession)

function onKeydown(e: KeyboardEvent) {
  if (e.key !== 'Escape') return
  if (store.ui.reassign) store.closeReassign()
  else if (store.ui.add) store.closeAdd()
  else if (store.ui.drawer) store.closeDrawer()
}
onMounted(() => window.addEventListener('keydown', onKeydown))
onUnmounted(() => window.removeEventListener('keydown', onKeydown))
</script>

<template>
  <TopBar />

  <main class="page">
    <ScenarioGuide :race="session.race" />

    <div class="main-grid">
      <section class="lane-column" aria-label="泳道复核区">
        <LaneOverview :race-id="raceId" />
        <LaneCard
          v-for="lane in session.race.laneCount"
          :key="`${raceId}-${lane}`"
          :race-id="raceId"
          :lane="lane"
        />
      </section>

      <aside class="side-column" aria-label="原始信号与操作记录">
        <div class="side-panel">
          <div class="side-tabs">
            <button
              class="side-tab"
              :class="{ active: store.ui.rawTab === 'raw' }"
              @click="store.ui.rawTab = 'raw'"
            >
              <Icon name="signal" :size="15" />
              原始信号流
              <span class="count">{{ session.raw.length }}</span>
            </button>
            <button
              class="side-tab"
              :class="{ active: store.ui.rawTab === 'log' }"
              @click="store.ui.rawTab = 'log'"
            >
              <Icon name="list" :size="15" />
              操作记录
              <span class="count">{{ session.txns.length }}</span>
            </button>
          </div>

          <RawSignalPanel
            v-if="store.ui.rawTab === 'raw'"
            :key="`raw-${raceId}`"
            :race-id="raceId"
          />
          <OperationLogPanel
            v-else
            :key="`log-${raceId}`"
            :race-id="raceId"
          />
        </div>
      </aside>
    </div>

    <footer class="footer-bar">
      <div>游泳社校内赛计时复核台 · 全部数据为本地模拟，不连接计时硬件 · 原始信号号与接收顺序永久保留</div>
      <div>复核操作可按泳道撤回；跨泳道改派两侧联动回滚 · 导出 CSV 含复核清单与原始号，便于与主机对账</div>
    </footer>
  </main>

  <NodeDrawer v-if="store.ui.drawer" :key="`drawer-${store.ui.drawer.raceId}-${store.ui.drawer.lane}-${store.ui.drawer.cpId}`" :target="store.ui.drawer" />
  <AddSupplementDialog v-if="store.ui.add" :key="`add-${store.ui.add.raceId}-${store.ui.add.lane}-${store.ui.add.cpId ?? 'x'}`" :target="store.ui.add" />
  <ReassignDialog v-if="store.ui.reassign" :key="`reassign-${store.ui.reassign.raceId}-${store.ui.reassign.signalId}`" :target="store.ui.reassign" />
  <ToastHost />
</template>
