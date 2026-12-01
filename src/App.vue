<script setup lang="ts">
import { computed } from 'vue'
import RoutePanel from './components/RoutePanel.vue'
import MapView from './components/MapView.vue'
import SetupPanel from './components/SetupPanel.vue'
import ComparePanel from './components/ComparePanel.vue'
import {
  activeConditionTab,
  compareMode,
  frozenPrefix,
  graph,
  nodeName,
  notice,
  restoredFromStorage,
  dismissNotice,
  startId,
  stops,
  setActiveTab,
  frozenLegs,
} from './state'

const startName = computed(() => nodeName.value.get(startId.value) ?? startId.value)
const stopNames = computed(() => stops.value.map((id) => nodeName.value.get(id) ?? id))
const frozenCount = computed(() => frozenPrefix.value?.completedStops ?? 0)

function handleTab(tab: 'A' | 'B') {
  setActiveTab(tab)
}

void activeConditionTab
void graph
void frozenLegs
</script>

<template>
  <div class="app">
    <header class="app-header">
      <div>
        <h1>社区活动 · 临时步行路线走查</h1>
        <p>
          虚拟街巷用节点和连线表示，不连任何地图账号。指定必到站和临时限制，看清路线为何绕行、哪一段被挡住、两套条件差在哪。
        </p>
      </div>
      <div class="header-actions">
        <span class="pill" title="起点">起点 {{ startName }}</span>
        <span class="pill">{{ stopNames.length }} 个必到站</span>
        <span v-if="frozenCount" class="pill accent">已定格 {{ frozenCount }} 站</span>
        <span v-if="restoredFromStorage" class="pill accent">已恢复上次起点与条件</span>
      </div>
    </header>

    <div v-if="notice" class="banner warn" role="status" style="margin-bottom: 12px">
      <div class="banner-title">提示</div>
      {{ notice }}
      <div class="row" style="margin-top: 6px">
        <button class="btn small" type="button" @click="dismissNotice">知道了</button>
      </div>
    </div>

    <main class="layout">
      <div class="col">
        <SetupPanel />
      </div>
      <div class="col">
        <section class="panel" aria-labelledby="map-title">
          <h2 id="map-title">
            <span>路线图</span>
            <span class="row" style="gap: 6px">
              <span v-if="compareMode" class="seg" role="tablist" aria-label="条件组">
                <button
                  type="button"
                  role="tab"
                  :aria-selected="activeConditionTab === 'A'"
                  :class="{ on: activeConditionTab === 'A' }"
                  @click="handleTab('A')"
                >
                  A
                </button>
                <button
                  type="button"
                  role="tab"
                  :aria-selected="activeConditionTab === 'B'"
                  :class="{ on: activeConditionTab === 'B' }"
                  @click="handleTab('B')"
                >
                  B
                </button>
              </span>
            </span>
          </h2>
          <MapView />
        </section>
        <RoutePanel />
        <ComparePanel />
      </div>
    </main>

    <footer class="hint" style="margin-top: 18px; text-align: center">
      <p v-if="stopNames.length" style="margin: 0">
        行程: {{ startName }} → {{ stopNames.join(' → ') }}
      </p>
      <p style="margin: 4px 0 0">
        所有数据都是内置的虚拟街巷，修改只会保存在本机浏览器里。
      </p>
    </footer>
  </div>
</template>
