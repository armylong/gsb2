<script setup lang="ts">
import { computed, ref } from 'vue'
import type { GestureEngine } from '../gesture/engine'
import { SCRIPTS, checkExpect, type CheckRow, type Metrics, type Script, type ScriptEvent } from '../gesture/scripts'

const props = defineProps<{
  engine: GestureEngine
  metrics: Metrics
  dispatch: (ev: ScriptEvent) => void
}>()

const current = ref<Script | null>(null)
const cursor = ref(0)
const playing = ref(false)
const results = ref<CheckRow[] | null>(null)

const total = computed(() => current.value?.events.length ?? 0)
const nextEv = computed(() => current.value?.events[cursor.value] ?? null)
const allPass = computed(() => (results.value ? results.value.every((r) => r.pass) : false))

function select(s: Script) {
  props.engine.resetAll()
  current.value = s
  cursor.value = 0
  results.value = null
}

function reset() {
  props.engine.resetAll()
  cursor.value = 0
  results.value = null
}

function step() {
  const s = current.value
  if (!s || cursor.value >= s.events.length) return
  props.dispatch(s.events[cursor.value])
  cursor.value++
  if (cursor.value >= s.events.length) finish()
}

function finish() {
  if (!current.value) return
  results.value = checkExpect(props.engine, current.value, props.metrics)
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

async function play() {
  const s = current.value
  if (!s || playing.value) return
  if (cursor.value >= s.events.length) reset()
  playing.value = true
  try {
    while (cursor.value < s.events.length) {
      const prevT = cursor.value > 0 ? s.events[cursor.value - 1].t : 0
      await sleep(Math.max(0, s.events[cursor.value].t - prevT))
      step()
    }
  } finally {
    playing.value = false
  }
}
</script>

<template>
  <section class="panel replay">
    <h2>脚本重放 <small>(合成 PointerEvent, 与真实指针同一条管线)</small></h2>
    <div class="scripts">
      <button
        v-for="s in SCRIPTS"
        :key="s.id"
        :class="{ on: current?.id === s.id }"
        @click="select(s)"
      >
        {{ s.name }}
      </button>
    </div>
    <p v-if="current" class="desc">{{ current.description }}</p>
    <div v-if="current" class="controls">
      <button :disabled="playing" @click="play">▶ 重放</button>
      <button :disabled="playing || cursor >= total" @click="step">逐步 ({{ cursor }}/{{ total }})</button>
      <button :disabled="playing" @click="reset">重置</button>
    </div>
    <div v-if="nextEv" class="next">
      下一事件: <code>#{{ nextEv.id }} {{ nextEv.type }} @ {{ nextEv.region }} ({{ nextEv.fx }}, {{ nextEv.fy }})</code>
    </div>
    <table v-if="results" class="results">
      <thead>
        <tr><th>字段</th><th>期望</th><th>实际</th><th></th></tr>
      </thead>
      <tbody>
        <tr v-for="r in results" :key="r.field" :class="{ bad: !r.pass }">
          <td>{{ r.field }}</td>
          <td>{{ r.want }}</td>
          <td>{{ r.got }}</td>
          <td>{{ r.pass ? '✓' : '✗' }}</td>
        </tr>
      </tbody>
    </table>
    <div v-if="results" class="verdict" :class="{ bad: !allPass }">
      {{ allPass ? '✓ 终态与期望一致' : '✗ 有字段不一致' }}
    </div>
  </section>
</template>

<style scoped>
.panel {
  background: #26292f;
  border: 1px solid #3a3e46;
  border-radius: 12px;
  padding: 14px 16px;
}
h2 {
  margin: 0 0 10px;
  font-size: 14px;
  color: #cfd4dc;
}
h2 small {
  font-weight: 400;
  color: #8b93a3;
  font-size: 11px;
}
.scripts {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.scripts button {
  background: #1b1d21;
  color: #b9bec8;
  border: 1px solid #3a3e46;
  border-radius: 7px;
  padding: 6px 10px;
  font-size: 12px;
  cursor: pointer;
}
.scripts button.on {
  border-color: #e0a34f;
  color: #e0a34f;
}
.desc {
  font-size: 12px;
  color: #9aa0ab;
  line-height: 1.6;
  margin: 10px 0 6px;
}
.controls {
  display: flex;
  gap: 8px;
  margin: 8px 0;
}
.controls button {
  background: #34507a;
  color: #e8ecf2;
  border: none;
  border-radius: 7px;
  padding: 7px 14px;
  font-size: 12px;
  cursor: pointer;
}
.controls button:disabled {
  opacity: 0.4;
  cursor: default;
}
.next {
  font-size: 11px;
  color: #8b93a3;
  margin: 4px 0;
}
.next code {
  color: #b9bec8;
}
.results {
  width: 100%;
  border-collapse: collapse;
  font-size: 12px;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  margin-top: 8px;
}
.results th,
.results td {
  text-align: left;
  padding: 3px 8px;
  border-bottom: 1px solid #33373f;
  color: #b9bec8;
}
.results tr.bad td {
  color: #e06c4f;
}
.verdict {
  margin-top: 8px;
  font-size: 13px;
  color: #3fa37c;
}
.verdict.bad {
  color: #e06c4f;
}
</style>
