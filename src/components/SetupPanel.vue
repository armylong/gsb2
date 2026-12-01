<script setup lang="ts">
import { computed, ref } from 'vue'
import {
  applyPreset,
  clearStops,
  graph,
  moveStop,
  nodeName,
  presets,
  resetAll,
  restoredFromStorage,
  selectedPreset,
  setStart,
  setCompareMode,
  setAvoidSteps,
  setActiveTab,
  activeConditionTab,
  startId,
  stops,
  toggleClosure,
  toggleStop,
  conditionsForTab,
  compareMode,
  closures,
  describeConditions,
  activePlan,
  planA,
  planB,
} from '../state'
import { closureSideText } from '../lib/display'

const showResetConfirm = ref(false)
const pickerFilter = ref('')

const filteredNodes = computed(() => {
  const q = pickerFilter.value.trim()
  if (!q) return graph.nodes
  return graph.nodes.filter((n) => n.name.includes(q) || n.id.includes(q))
})

const presetDescription = computed(() => presets.find((p) => p.id === selectedPreset.value)?.description ?? '')

const orderedStops = computed(() =>
  stops.value.map((id, index) => ({ id, index, name: nodeName.value.get(id) ?? id })),
)

function toggleCompare() {
  setCompareMode(!compareMode.value)
}

function confirmReset() {
  resetAll()
  showResetConfirm.value = false
}

const currentConditions = computed(() => conditionsForTab(activeConditionTab.value))
</script>

<template>
  <div class="stack">
    <section class="panel" aria-labelledby="setup-title">
      <h2 id="setup-title">
        <span>01 · 走查条件</span>
        <span v-if="restoredFromStorage" class="pill accent">已恢复上次设置</span>
      </h2>

      <div class="stack">
        <div class="row spread">
          <label for="preset-select" class="hint" style="font-weight: 600; color: var(--ink)">
            示例场景
          </label>
          <div class="preset-grid" role="group" aria-label="示例场景">
            <button
              v-for="preset in presets"
              :key="preset.id"
              class="preset-chip"
              :class="{ on: selectedPreset === preset.id }"
              type="button"
              @click="applyPreset(preset.id)"
            >
              {{ preset.title }}
            </button>
          </div>
        </div>
        <p v-if="presetDescription" class="preset-note">{{ presetDescription }}</p>

        <div class="row spread" style="margin-top: 4px">
          <span class="hint" style="font-weight: 600; color: var(--ink)">起点</span>
          <select
            aria-label="起点"
            :value="startId"
            @change="setStart(($event.target as HTMLSelectElement).value)"
          >
            <option v-for="node in graph.nodes" :key="node.id" :value="node.id">
              {{ node.name }}{{ node.steps ? ' (有台阶)' : '' }}
            </option>
          </select>
        </div>

        <div>
          <div class="row spread">
            <span class="hint" style="font-weight: 600; color: var(--ink)">
              必到站 (按顺序经过)
            </span>
            <button v-if="stops.length" class="btn ghost small" type="button" @click="clearStops">
              清空
            </button>
          </div>
          <ol v-if="orderedStops.length" class="stop-list" style="margin-top: 8px">
            <li v-for="(stop, i) in orderedStops" :key="stop.id" class="stop-item">
              <span class="stop-index" aria-hidden="true">{{ i + 1 }}</span>
              <span>
                {{ stop.name }}
                <span class="pill" style="margin-left: 6px">第 {{ i + 1 }} 站</span>
              </span>
              <span class="stop-actions">
                <button
                  class="btn icon"
                  type="button"
                  :disabled="i === 0"
                  :aria-label="`把 ${stop.name} 上移`"
                  @click="moveStop(stop.id, -1)"
                >
                  ↑
                </button>
                <button
                  class="btn icon"
                  type="button"
                  :disabled="i === orderedStops.length - 1"
                  :aria-label="`把 ${stop.name} 下移`"
                  @click="moveStop(stop.id, 1)"
                >
                  ↓
                </button>
                <button
                  class="btn icon"
                  type="button"
                  :aria-label="`移除 ${stop.name}`"
                  @click="toggleStop(stop.id)"
                >
                  ✕
                </button>
              </span>
            </li>
          </ol>
          <p v-else class="hint" style="margin-top: 6px">
            还没有必到站。点下面的节点或地图上的圆圈即可按顺序添加。
          </p>

          <div class="row" style="margin-top: 8px">
            <input
              v-model="pickerFilter"
              type="search"
              placeholder="筛选节点名称…"
              aria-label="筛选节点名称"
              style="flex: 1; min-width: 120px; padding: 7px 9px; border: 1px solid var(--line); border-radius: 8px; background: #fffdf9"
            />
          </div>
          <div class="node-picker" style="margin-top: 8px" role="group" aria-label="节点清单">
            <button
              v-for="node in filteredNodes"
              :key="node.id"
              type="button"
              class="node-pick"
              :class="{
                on: stops.includes(node.id),
                start: node.id === startId,
              }"
              :aria-pressed="stops.includes(node.id)"
              :aria-disabled="node.id === startId"
              :aria-label="`${node.name}${node.id === startId ? '，当前起点，不能同时作为必到站' : stops.includes(node.id) ? '，已选为必到站' : '，点击加入必到站'}`"
              :title="node.id === startId ? '起点不能同时作为必到站' : ''"
              @click="node.id !== startId && toggleStop(node.id)"
            >
              <span>{{ node.name }}</span>
              <span class="pick-meta">
                {{ node.id === startId ? '起点' : stops.includes(node.id) ? `第 ${stops.indexOf(node.id) + 1} 站` : node.steps ? '有台阶' : '可选必到站' }}
              </span>
            </button>
          </div>
        </div>
      </div>
    </section>

    <section class="panel" aria-labelledby="conditions-title">
      <h2 id="conditions-title">
        <span>02 · 限制与封路</span>
        <span class="row" style="gap: 6px">
          <span v-if="compareMode" class="seg" role="tablist" aria-label="条件组">
            <button
              type="button"
              role="tab"
              :aria-selected="activeConditionTab === 'A'"
              :class="{ on: activeConditionTab === 'A' }"
              @click="setActiveTab('A')"
            >
              条件 A
            </button>
            <button
              type="button"
              role="tab"
              :aria-selected="activeConditionTab === 'B'"
              :class="{ on: activeConditionTab === 'B' }"
              @click="setActiveTab('B')"
            >
              条件 B
            </button>
          </span>
        </span>
      </h2>

      <div class="stack">
        <label class="check-row" :class="{ on: currentConditions.avoidSteps }">
          <input
            type="checkbox"
            :checked="currentConditions.avoidSteps"
            @change="setAvoidSteps(activeConditionTab, ($event.target as HTMLInputElement).checked)"
          />
          <span>
            <span class="check-title">避开台阶</span>
            <span class="check-sub">台阶节点之间的石阶路将不可通行, 路线会绕行。</span>
          </span>
        </label>

        <div>
          <span class="hint" style="font-weight: 600; color: var(--ink); display: block; margin-bottom: 6px">
            临时封路
          </span>
          <div class="stack" style="gap: 6px">
            <label
              v-for="closure in closures"
              :key="closure.id"
              class="check-row"
              :class="{ on: currentConditions.closures[closure.id] }"
            >
              <input
                type="checkbox"
                :checked="currentConditions.closures[closure.id]"
                @change="toggleClosure(activeConditionTab, closure.id)"
              />
              <span>
                <span class="check-title">
                  {{ closure.label }}
                  <span class="pill" :class="{ warn: closure.side !== 'both' }">
                    {{ closure.side === 'both' ? '双向' : '单向' }}
                  </span>
                </span>
                <span class="check-sub">
                  {{ closureSideText(closure, graph) }}。{{ closure.note }}
                </span>
              </span>
            </label>
          </div>
        </div>

        <div class="row spread">
          <button class="btn" type="button" @click="toggleCompare">
            {{ compareMode ? '关闭 A/B 对比' : '开启 A/B 对比' }}
          </button>
          <button v-if="!showResetConfirm" class="btn ghost small" type="button" @click="showResetConfirm = true">
            重置全部
          </button>
          <span v-else class="row" style="gap: 6px">
            <span class="hint">确认清空所有设置?</span>
            <button class="btn small danger" type="button" @click="confirmReset">确认重置</button>
            <button class="btn small" type="button" @click="showResetConfirm = false">取消</button>
          </span>
        </div>

        <p class="hint">
          当前 {{ activeConditionTab }} 组: {{ describeConditions(currentConditions) }}
          <template v-if="compareMode">
            · A 组 {{ planA.found ? '可走通' : '不通' }}, B 组 {{ planB.found ? '可走通' : '不通' }}
          </template>
          <template v-else>
            · {{ activePlan.found ? '可走通' : '不通' }}
          </template>
        </p>
      </div>
    </section>
  </div>
</template>
