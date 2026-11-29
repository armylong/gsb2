<script setup lang="ts">
import { ref } from 'vue'
import { store, derived, mergeSelected, confirmIndependent } from '../store'
import type { PairAssessment, SuggestedGroup } from '../types'
import ExcludedPairs from './ExcludedPairs.vue'

const openPairs = ref<Set<string>>(new Set())
const openGroups = ref<Set<string>>(new Set())

function toggle(set: Set<string>, key: string): Set<string> {
  const next = new Set(set)
  if (next.has(key)) next.delete(key)
  else next.add(key)
  return next
}
function togglePair(k: string) { openPairs.value = toggle(openPairs.value, k) }
function toggleGroup(k: string) { openGroups.value = toggle(openGroups.value, k) }

function adoptGroup(g: SuggestedGroup) {
  store.selectedIds = [...g.recordIds]
  mergeSelected() // 统一走归群入口，冲突检测一致生效
}

function markIndependent(p: PairAssessment) {
  confirmIndependent(p.aId, p.bId)
}

function isIndependent(key: string): boolean {
  return store.independentPairs.includes(key)
}
</script>

<template>
  <div class="panel">
    <h3>系统建议（按飞行用时、报告时间、标记逐条给出理由）</h3>

    <div v-if="derived.suggestions.value.length === 0 && derived.pairs.value.length === 0" class="empty">
      当前记录之间没有找到足够相似的候选对。
    </div>

    <div v-for="g in derived.suggestions.value" :key="g.id" class="sug-group">
      <div class="sug-head" @click="toggleGroup(g.id)">
        <strong>候选组 {{ g.id }}</strong>：{{ g.recordIds.join('、') }}
        <span v-if="g.sharedWith.length" class="mutex">
          ⚠ 与候选组 {{ g.sharedWith.join('、') }} 共享记录，二者互斥，只能采纳其一
        </span>
        <span class="toggle">{{ openGroups.has(g.id) ? '收起' : '展开理由' }}</span>
      </div>
      <div v-if="openGroups.has(g.id)" class="sug-body">
        <div v-for="p in g.pairs" :key="p.key" class="pair">
          <div class="pair-head" @click="togglePair(g.id + p.key)">
            {{ p.aId }} ↔ {{ p.bId }}（相似度 {{ p.score }}）
            <span class="toggle">{{ openPairs.has(g.id + p.key) ? '−' : '+' }}</span>
          </div>
          <ul v-if="openPairs.has(g.id + p.key)">
            <li v-for="(r, i) in p.reasons" :key="i" :class="r.kind">
              {{ r.kind === 'for' ? '✓' : '✗' }} {{ r.text }}
            </li>
          </ul>
        </div>
        <button class="adopt" @click="adoptGroup(g)">采纳：把 {{ g.recordIds.join('、') }} 归为一群</button>
      </div>
    </div>

    <h4>候选对（含未入组的）</h4>
    <div v-for="p in derived.pairs.value" :key="p.key" class="pair">
      <div class="pair-head" @click="togglePair('solo' + p.key)">
        {{ p.aId }} ↔ {{ p.bId }}（相似度 {{ p.score }}）
        <span v-if="isIndependent(p.key)" class="indep">已确认独立</span>
        <span class="toggle">{{ openPairs.has('solo' + p.key) ? '−' : '+' }}</span>
      </div>
      <ul v-if="openPairs.has('solo' + p.key)">
        <li v-for="(r, i) in p.reasons" :key="i" :class="r.kind">
          {{ r.kind === 'for' ? '✓' : '✗' }} {{ r.text }}
        </li>
      </ul>
    </div>

    <h4>被排除的组合（物理上不可能为同一群）</h4>
    <ExcludedPairs @mark-independent="markIndependent" />
  </div>
</template>

<style scoped>
.panel { background: #fff; border: 1px solid #e5e7eb; border-radius: 10px; padding: 12px; }
h3 { margin: 0 0 8px; font-size: 14px; }
h4 { margin: 14px 0 6px; font-size: 13px; color: #374151; }
.empty { color: #9ca3af; font-size: 13px; }
.sug-group { border: 1px solid #e5e7eb; border-radius: 8px; margin-bottom: 8px; }
.sug-head { padding: 8px 10px; cursor: pointer; font-size: 13px; }
.sug-body { border-top: 1px solid #f3f4f6; padding: 8px 10px; }
.mutex { color: #b45309; font-size: 12px; margin-left: 8px; }
.toggle { float: right; color: #6b7280; font-size: 12px; }
.pair { margin: 4px 0; }
.pair-head { cursor: pointer; font-size: 13px; padding: 3px 0; }
ul { margin: 4px 0 8px; padding-left: 18px; }
li { font-size: 12.5px; margin: 2px 0; }
li.for { color: #15803d; }
li.against { color: #b91c1c; }
.adopt { margin-top: 6px; background: #2563eb; color: #fff; border: none; border-radius: 6px; padding: 6px 12px; cursor: pointer; font-size: 13px; }
.indep { color: #b91c1c; font-size: 12px; margin-left: 6px; }
</style>
