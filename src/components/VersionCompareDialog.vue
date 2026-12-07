<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { state, actions, bundle } from '../store'
import { buildConversion } from '../lib/calibration'
import { kindLabel } from '../lib/calibration'
import { formatDelta, formatTime } from '../lib/time'

const props = defineProps<{ open: boolean; initialVersionId?: string }>()
const emit = defineEmits<{ close: [] }>()

const selectedVersionId = ref<string>('')

watch(
  () => props.open,
  (open) => {
    if (!open) return
    const preferred =
      props.initialVersionId && state.versions.some((v) => v.id === props.initialVersionId)
        ? props.initialVersionId
        : state.versions.find((v) => v.id === state.activeVersionId)?.id ?? state.versions[0]?.id ?? ''
    selectedVersionId.value = preferred
  },
  { immediate: true },
)

const selectedVersion = computed(() => state.versions.find((v) => v.id === selectedVersionId.value))

const versionBundle = computed(() =>
  selectedVersion.value ? buildConversion(selectedVersion.value.groups, state.events) : null,
)

interface DiffRow {
  id: string
  clock: 'A' | 'B'
  reading: number
  currentRef: number | null
  currentKind: string
  oldRef: number | null
  oldKind: string
  delta: number | null
}

const rows = computed<DiffRow[]>(() => {
  if (!versionBundle.value) return []
  return [...state.events]
    .sort((x, y) => (x.clock === y.clock ? x.reading - y.reading || x.seq - y.seq : x.clock < y.clock ? -1 : 1))
    .map((e) => {
      const cur = bundle.value.byEvent.get(e.id)
      const old = versionBundle.value!.byEvent.get(e.id)
      const delta = cur?.ref !== null && cur?.ref !== undefined && old?.ref !== null && old?.ref !== undefined
        ? cur.ref - old.ref
        : null
      return {
        id: e.id,
        clock: e.clock,
        reading: e.reading,
        currentRef: cur?.ref ?? null,
        currentKind: cur ? kindLabel(cur.kind) : '—',
        oldRef: old?.ref ?? null,
        oldKind: old ? kindLabel(old.kind) : '—',
        delta,
      }
    })
})

const movedCount = computed(() => rows.value.filter((r) => r.delta !== null && Math.abs(r.delta) >= 0.5).length)
const beyondTol = computed(() => rows.value.filter((r) => r.delta !== null && Math.abs(r.delta) > state.tolerance).length)

function restoreSelected(): void {
  if (!selectedVersion.value) return
  if (window.confirm(`恢复 v${selectedVersion.value.seq} 的校准数据？当前校准会作为一个新版本保留，人工配对不受影响。`)) {
    actions.restoreVersion(selectedVersion.value.id)
  }
}
</script>

<template>
  <div v-if="open" class="modal-backdrop" @click.self="emit('close')" role="dialog" aria-modal="true" aria-label="换算版本对照">
    <div class="modal">
      <div class="modal-head">
        <h2 class="card-title" style="font-size:16px">换算版本对照</h2>
        <span class="badge badge-ghost">旧版换算可随时查看</span>
        <div class="spacer"></div>
        <button class="icon-btn" aria-label="关闭" @click="emit('close')">✕</button>
      </div>

      <div class="modal-body">
        <div class="row-actions" style="margin-bottom:12px">
          <label class="small muted" for="ver-select">选择校准版本：</label>
          <select id="ver-select" v-model="selectedVersionId" style="min-width:320px">
            <option v-for="v in [...state.versions].reverse()" :key="v.id" :value="v.id">
              v{{ v.seq }} · {{ v.label }} {{ v.consistent ? '' : '【有冲突】' }}
            </option>
          </select>
          <button class="btn btn-sm" @click="restoreSelected">恢复此版校准</button>
        </div>

        <div v-if="selectedVersion" class="banner" :class="selectedVersion.consistent ? 'banner-good' : 'banner-crit'">
          <span class="banner-icon">{{ selectedVersion.consistent ? '✓' : '⚠' }}</span>
          <p>
            所选版本 v{{ selectedVersion.seq }}（{{ new Date(selectedVersion.createdAt).toLocaleString('zh-CN') }}）：
            {{ selectedVersion.consistent ? '校准时序一致，换算可用。' : `含 ${selectedVersion.issues.length} 项校准冲突。` }}
            本表逐事件对比<b>当前生效换算</b>与<b>所选版本换算</b>；查看不会改动时间线。
            两版位置移动 ≥0.5s 的事件有 {{ movedCount }} 条，其中超过当前容差 ±{{ state.tolerance }}s 的有 {{ beyondTol }} 条。
          </p>
        </div>

        <div class="table-wrap" style="max-height:52vh">
          <table class="data-table">
            <thead>
              <tr>
                <th>钟</th>
                <th>原读数</th>
                <th>当前版换算</th>
                <th>当前类型</th>
                <th>所选版换算</th>
                <th>所选类型</th>
                <th>位移（当前−所选）</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="r in rows" :key="r.id">
                <td><span class="badge" :class="r.clock === 'A' ? 'badge-a' : 'badge-b'">钟{{ r.clock }}</span></td>
                <td class="tnum">{{ formatTime(r.reading, 1) }}</td>
                <td class="tnum diff-new">{{ r.currentRef === null ? '—' : formatTime(r.currentRef, 1) }}</td>
                <td><span class="badge badge-neutral">{{ r.currentKind }}</span></td>
                <td class="tnum diff-old">{{ r.oldRef === null ? '—' : formatTime(r.oldRef, 1) }}</td>
                <td><span class="badge badge-neutral">{{ r.oldKind }}</span></td>
                <td class="tnum" :style="{ color: r.delta !== null && Math.abs(r.delta) > state.tolerance ? 'var(--critical)' : 'var(--ink-2)', fontWeight: 700 }">
                  {{ r.delta === null ? '—' : formatDelta(r.delta) }}
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      <div class="modal-foot">
        <span class="small muted" style="margin-right:auto;align-self:center">提示：固定时间线（📌）保存的是当时的事件位置，与这里的版本对照互补。</span>
        <button class="btn btn-primary" @click="emit('close')">完成</button>
      </div>
    </div>
  </div>
</template>
