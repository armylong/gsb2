<script setup lang="ts">
import { onMounted, ref } from 'vue'
import ChangesPanel from './components/ChangesPanel.vue'
import ComparePanel from './components/ComparePanel.vue'
import PlanView from './components/PlanView.vue'
import SceneryPanel from './components/SceneryPanel.vue'
import SeatPanel from './components/SeatPanel.vue'
import SideView from './components/SideView.vue'
import { downloadChecklist, RULE_TEXT } from './export'
import { presets } from './presets'
import { addScenery, applyPreset, state } from './store'

const presetId = ref(presets[0].id)
const showRule = ref(false)

function onPresetChange(): void {
  const p = presets.find((v) => v.id === presetId.value)
  if (p) applyPreset(p)
}

onMounted(() => {
  applyPreset(presets[0])
})
</script>

<template>
  <div class="app">
    <header>
      <h1>布景视线核对</h1>
      <select v-model="presetId" @change="onPresetChange">
        <option v-for="p in presets" :key="p.id" :value="p.id">预设: {{ p.name }}</option>
      </select>
      <button @click="addScenery">+ 加布景</button>
      <button @click="downloadChecklist">导出座位检查表</button>
      <button @click="showRule = !showRule">判断口径</button>
      <span class="small">{{ presets.find((p) => p.id === presetId)?.description }}</span>
    </header>
    <div v-if="showRule" class="panel rule">{{ RULE_TEXT }}</div>
    <main>
      <section class="left">
        <PlanView />
        <div class="small">平面: 点座位看视线(橙=低位目标, 紫=高位目标; 实线被挡/虚线可见, 红叉为遮挡点)。布景可直接拖动。</div>
      </section>
      <section class="right">
        <div class="panel">
          <h2>侧面剖面(沿选中视线)</h2>
          <div class="target-pick">
            目标:
            <button
              v-for="t in state.targets"
              :key="t.id"
              :class="{ active: state.selectedTargetId === t.id }"
              @click="state.selectedTargetId = t.id"
            >
              {{ t.name }}
            </button>
          </div>
          <SideView />
        </div>
        <ComparePanel />
        <ChangesPanel />
      </section>
    </main>
    <section class="bottom">
      <SceneryPanel />
      <SeatPanel />
    </section>
  </div>
</template>

<style scoped>
.app { max-width: 1280px; margin: 0 auto; padding: 12px; display: flex; flex-direction: column; gap: 10px; }
header { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; }
h1 { font-size: 18px; margin: 0; }
.rule { font-size: 13px; line-height: 1.6; }
main { display: flex; gap: 10px; align-items: flex-start; }
.left { flex: 0 0 auto; }
.right { flex: 1; display: flex; flex-direction: column; gap: 10px; min-width: 0; }
.bottom { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
.target-pick { display: flex; gap: 6px; align-items: center; font-size: 12px; margin-bottom: 6px; }
</style>
