<script setup lang="ts">
import { computed, reactive, watch } from 'vue'
import type { Settings } from '../composables/useProofState'

const props = defineProps<{
  settings: Settings
  effectiveSizes: number[]
  autoSizes: number[]
}>()

const emit = defineEmits<{
  (e: 'apply', patch: Partial<Settings>): void
  (e: 'undo'): void
  (e: 'affected', vols: Set<number>): void
}>()

// 本地草稿,确认前不动全局拼版结果
const draft = reactive<{ sizes: number[] }>({ sizes: [] })
const dirty = computed(
  () =>
    draft.sizes.length > 0 &&
    draft.sizes.every((s) => Number.isInteger(s) && s >= 1) &&
    draft.sizes.reduce((a, b) => a + b, 0) === props.settings.pageCount,
)
const sum = computed(() => draft.sizes.reduce((a, b) => a + b, 0))
const remainder = computed(() => props.settings.pageCount - sum.value)

watch(
  () => props.settings.pageCount,
  () => (draft.sizes = []),
)

function startFromAuto() {
  draft.sizes = [...props.autoSizes]
}
function startFromCurrent() {
  draft.sizes = [...props.effectiveSizes]
}
function addVolume() {
  if (remainder.value <= 0) return
  draft.sizes.push(Math.min(4, remainder.value))
}
function removeVolume(i: number) {
  draft.sizes.splice(i, 1)
}
function apply() {
  if (!dirty.value) return
  emit('apply', { volumeSizes: [...draft.sizes] })
  draft.sizes = []
}
function clearSplit() {
  emit('apply', { volumeSizes: [] })
  draft.sizes = []
}

const palette = ['#6366f1', '#0ea5e9', '#10b981', '#f59e0b', '#ef4444', '#8b5cf6', '#14b8a6']

// 受影响的纸张:草稿与当前生效方案不同的册(按起点范围比对)
const affectedVolumes = computed<Set<number>>(() => {
  if (!dirty.value) return new Set()
  const out = new Set<number>()
  const n = Math.max(draft.sizes.length, props.effectiveSizes.length)
  for (let i = 0; i < n; i++) {
    const d = draft.sizes[i]
    const e = props.effectiveSizes[i]
    if (d !== e) {
      out.add(i)
      // 边界移动会同时波及相邻册
      if (i > 0) out.add(i - 1)
      if (i + 1 < n) out.add(i + 1)
    }
  }
  return out
})

watch(affectedVolumes, (v) => emit('affected', new Set(v)), { immediate: true })
</script>

<template>
  <div class="split-editor">
    <div class="hint" style="font-weight: 600; color: var(--ink)">分册拆分点(按真实页数)</div>

    <div v-if="draft.sizes.length === 0" class="hint">
      当前生效:
      <strong v-if="settings.volumeSizes.length === 0">自动拆分</strong>
      <strong v-else>自定义 {{ effectiveSizes.join(' / ') }} 页</strong>
      <div style="display: flex; gap: 6px; margin-top: 8px; flex-wrap: wrap">
        <button class="btn" @click="startFromAuto">按自动方案开始编辑</button>
        <button class="btn" @click="startFromCurrent">按当前方案编辑</button>
      </div>
    </div>

    <template v-else>
      <div class="split-bar">
        <i
          v-for="(s, i) in draft.sizes"
          :key="i"
          :style="{
            width: (s / settings.pageCount) * 100 + '%',
            background: palette[i % palette.length],
          }"
          :title="`第 ${i + 1} 册 ${s} 页`"
        />
      </div>
      <div v-for="(_, i) in draft.sizes" :key="i" class="split-row">
        <span style="min-width: 52px">第 {{ i + 1 }} 册</span>
        <input
          v-model.number="draft.sizes[i]"
          type="number"
          min="1"
          :max="settings.pageCount"
        />
        <span class="hint">真实页</span>
        <button class="btn ghost" @click="removeVolume(i)" style="margin-left: auto">删除</button>
      </div>
      <div class="hint">
        已分 {{ sum }} / {{ settings.pageCount }} 页,
        <span :class="{ warn: remainder < 0 }">剩余 {{ remainder }} 页</span>;
        各册会自动补白到 4 的倍数,中间册空白只能在尾部。
      </div>
      <p v-if="!draft.sizes.every((s) => Number.isInteger(s) && s >= 1)" class="warn">
        每册页数必须是 ≥1 的整数。
      </p>
      <p v-else-if="draft.sizes.some((s) => s > settings.maxSheetsPerVolume * 4)" class="warn">
        有册超过单册 {{ settings.maxSheetsPerVolume }} 张({{ settings.maxSheetsPerVolume * 4 }}
        页)上限,将标红提示。
      </p>
      <div style="display: flex; gap: 6px; flex-wrap: wrap">
        <button class="btn" :disabled="remainder <= 0" @click="addVolume">再加一册</button>
        <button class="btn primary" :disabled="!dirty || remainder !== 0" @click="apply">
          应用拆分(可撤回)
        </button>
        <button class="btn ghost" @click="draft.sizes = []">放弃草稿</button>
      </div>
      <p class="hint">应用前,展开图中橙色描边的是会被影响的纸张/册。</p>
    </template>

    <button
      v-if="settings.volumeSizes.length > 0 && draft.sizes.length === 0"
      class="btn ghost"
      @click="clearSplit"
    >
      恢复自动拆分
    </button>
  </div>
</template>
