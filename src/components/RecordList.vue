<script setup lang="ts">
import { store, derived } from '../store'
import { recordColor } from '../groupColors'
import { fmtTime } from '../types'

function zoneName(id: string): string {
  return store.exercise.zones.find((z) => z.id === id)?.name ?? id
}

function toggle(id: string) {
  const i = store.selectedIds.indexOf(id)
  if (i >= 0) store.selectedIds.splice(i, 1)
  else store.selectedIds.push(id)
}
</script>

<template>
  <div class="panel">
    <h3>原始记录（估算范围原样保留）</h3>
    <table>
      <thead>
        <tr>
          <th></th><th>编号</th><th>观测组</th><th>片区</th><th>时段</th><th>估算数量</th><th>可辨识标记</th><th>归属</th>
        </tr>
      </thead>
      <tbody>
        <tr
          v-for="r in store.records" :key="r.id"
          :class="{ hl: store.highlightId === r.id, focus: store.statFocusIds.includes(r.id), late: r.isLateReport }"
          @mouseenter="store.highlightId = r.id"
          @mouseleave="store.highlightId = null"
        >
          <td><input type="checkbox" :checked="store.selectedIds.includes(r.id)" @change="toggle(r.id)" /></td>
          <td class="rid">{{ r.id }}<span v-if="r.isLateReport" class="badge">补报</span></td>
          <td>{{ r.observer }}</td>
          <td>{{ zoneName(r.zoneId) }}</td>
          <td>{{ fmtTime(r.startMin) }}–{{ fmtTime(r.endMin) }}</td>
          <td class="range">{{ r.countMin }}–{{ r.countMax }} 只</td>
          <td>
            <span v-for="m in r.marks" :key="m" class="mark">{{ m }}</span>
          </td>
          <td>
            <span
              class="chip"
              :style="{ background: recordColor(r.id) }"
            >{{ derived.groupOf.value.get(r.id)?.id ?? '未归群' }}</span>
          </td>
        </tr>
      </tbody>
    </table>
    <p v-if="store.selectedIds.length >= 2" class="hint">
      已选 {{ store.selectedIds.length }} 条，可在下方"核对操作"里归群或确认独立。
    </p>
  </div>
</template>

<style scoped>
.panel { background: #fff; border: 1px solid #e5e7eb; border-radius: 10px; padding: 12px; }
h3 { margin: 0 0 8px; font-size: 14px; }
table { width: 100%; border-collapse: collapse; font-size: 13px; }
th, td { text-align: left; padding: 6px 8px; border-bottom: 1px solid #f3f4f6; vertical-align: top; }
th { color: #6b7280; font-weight: 600; font-size: 12px; }
tr.hl td { background: #fef3c7; }
tr.focus td { background: #e0e7ff; }
.rid { font-weight: 700; white-space: nowrap; }
.range { white-space: nowrap; font-variant-numeric: tabular-nums; }
.mark { display: inline-block; background: #f3f4f6; border-radius: 4px; padding: 1px 6px; margin: 0 4px 2px 0; font-size: 12px; }
.chip { color: #fff; border-radius: 4px; padding: 1px 8px; font-size: 12px; white-space: nowrap; }
.badge { background: #fef08a; color: #854d0e; border-radius: 4px; padding: 0 4px; font-size: 11px; margin-left: 4px; }
.hint { margin: 8px 0 0; font-size: 12px; color: #6b7280; }
</style>
