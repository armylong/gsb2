<script setup lang="ts">
import { computed } from 'vue'
import { buildChecklist } from '../engine/engine'
import type { ChecklistRow } from '../engine/engine'
import type { MatchConfig, Timeline } from '../engine/types'

const props = defineProps<{
  timeline: Timeline
  config: MatchConfig
}>()

const rows = computed<ChecklistRow[]>(() => buildChecklist(props.timeline))

const name = (id: string) =>
  [...props.config.players.A, ...props.config.players.B].find((p) => p.id === id)?.name ?? id
const teamName = (t: 'A' | 'B') => props.config.teamNames[t]
const courtText = (c: 'left' | 'right') => (c === 'left' ? '左' : '右')

function exportCsv() {
  const head = '回合,局,回合前比分,发球方,发球人,发球区,接球人,接球区,得分方,换位,换场,局终,备注'
  const lines = rows.value.map((r) =>
    [
      r.no,
      r.game,
      r.scoreBefore,
      teamName(r.servingTeam),
      name(r.serverId),
      courtText(r.serverCourt),
      name(r.receiverId),
      courtText(r.receiverCourt),
      teamName(r.winner),
      r.swapped ? '是' : '',
      r.flipped ? '是' : '',
      r.gameEnded ? '是' : '',
      `"${r.note.replace(/"/g, '""')}"`,
    ].join(','),
  )
  const blob = new Blob(['﻿' + [head, ...lines].join('\n')], { type: 'text/csv;charset=utf-8' })
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob)
  a.download = '发接球核对表.csv'
  a.click()
  URL.revokeObjectURL(a.href)
}
</script>

<template>
  <div class="checklist">
    <div class="bar">
      <h3>发接球核对表</h3>
      <button class="mini" @click="exportCsv">导出 CSV</button>
    </div>
    <table>
      <thead>
        <tr>
          <th>#</th><th>局</th><th>比分</th><th>发球</th><th>接球</th><th>得分</th><th>标记</th><th>备注</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="r in rows" :key="r.no">
          <td>{{ r.no }}</td>
          <td>{{ r.game }}</td>
          <td>{{ r.scoreBefore }}</td>
          <td>{{ teamName(r.servingTeam) }}·{{ name(r.serverId) }}（{{ courtText(r.serverCourt) }}）</td>
          <td>{{ name(r.receiverId) }}（{{ courtText(r.receiverCourt) }}）</td>
          <td>{{ teamName(r.winner) }}</td>
          <td>
            <span v-if="r.swapped">换位 </span>
            <span v-if="r.flipped">换场 </span>
            <span v-if="r.gameEnded">局终</span>
          </td>
          <td class="note">{{ r.note }}</td>
        </tr>
      </tbody>
    </table>
    <p v-if="!rows.length" class="empty">还没有回合记录。</p>
  </div>
</template>

<style scoped>
.bar {
  display: flex;
  justify-content: space-between;
  align-items: center;
}
table {
  width: 100%;
  border-collapse: collapse;
  font-size: 12px;
}
th,
td {
  border-bottom: 1px solid #2a2a2a;
  padding: 4px 6px;
  text-align: left;
}
th {
  color: #999;
  font-weight: 500;
}
.note {
  color: #999;
  max-width: 140px;
}
.empty {
  color: #777;
}
.mini {
  font-size: 12px;
  padding: 2px 8px;
}
</style>
