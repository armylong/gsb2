<script setup lang="ts">
import { computed } from 'vue'
import CameraPanel from './components/CameraPanel.vue'
import TableSwitchModal from './components/TableSwitchModal.vue'
import { useExposureStore } from './lib/store'
import { TABLES, SAMPLES } from './lib/exposure'

const store = useExposureStore()

// 模板需要普通对象（computed 在深层属性上不会自动解包）
const suggestionList = computed(() => store.suggestions.value)
const boundaryList = computed(() => store.boundary.value)

const pendingPanel = computed(() =>
  store.panels.A.pendingSwitch ? store.panels.A : store.panels.B.pendingSwitch ? store.panels.B : null,
)
const pendingMapping = computed(() => pendingPanel.value?.pendingSwitch ?? null)
const pendingTableName = computed(() =>
  pendingMapping.value ? TABLES[pendingMapping.value.to].name : '',
)

function loadSampleBoth(index: number) {
  // 参照锁定的一侧不允许改动，store 内部会拦截；未锁的一侧加载样例
  store.loadSample(store.panels.A, index)
  store.loadSample(store.panels.B, index)
}
</script>

<template>
  <header class="app-header">
    <h1>曝光三拨盘 · 快门 / 光圈 / ISO 联动课堂演示</h1>
    <p>
      转动任一拨盘，观察每档改变的档数与曝光差读数；锁定一个或两个拨盘后，系统给出靠近目标曝光的真实有档组合。
      两台相机可并排对比，锁住一侧作参照，另一侧的每一项补偿都会被读数解释。
    </p>
    <div class="sample-bar">
      <button
        v-for="(s, i) in SAMPLES"
        :key="s.id"
        class="sample-btn"
        :title="s.story"
        @click="loadSampleBoth(i)"
      >📷 {{ s.title }}</button>
    </div>
  </header>

  <div class="boards">
    <CameraPanel
      :panel="store.panels.A"
      :store="store"
      :suggestions="suggestionList.A"
      :boundary="boundaryList.A"
    />
    <CameraPanel
      :panel="store.panels.B"
      :store="store"
      :suggestions="suggestionList.B"
      :boundary="boundaryList.B"
    />
  </div>

  <TableSwitchModal
    v-if="pendingPanel && pendingMapping"
    :mapping="pendingMapping"
    :to-table-name="pendingTableName"
    @confirm="(choices) => pendingPanel && store.confirmTableSwitch(pendingPanel, choices)"
    @cancel="pendingPanel && store.cancelTableSwitch(pendingPanel)"
  />
</template>
