<script setup lang="ts">
import { computed } from 'vue'
import type { HandoverRecord } from '../domain/types'
import { compareSelection } from '../state/desk'

const props = defineProps<{
  outgoing: HandoverRecord | null
  incoming: HandoverRecord[]
}>()

const rows = computed(() => compareSelection(props.outgoing, props.incoming))
</script>

<template>
  <div class="diff" aria-label="字段与备注差异">
    <p v-if="!outgoing" class="diff-empty">先在交出方选一条记录，再选接收方记录，即可并排看各字段差别。</p>
    <p v-else-if="incoming.length === 0" class="diff-empty">再选至少一条接收方记录，差异会逐字段列出。</p>
    <table v-else class="diff-table">
      <thead>
        <tr>
          <th scope="col" class="diff-label-col">字段</th>
          <th scope="col" class="diff-out-col">交出 {{ outgoing.code }}</th>
          <th
            v-for="record in incoming"
            :key="record.id"
            scope="col"
            class="diff-in-col"
          >接收 {{ record.code }}</th>
        </tr>
      </thead>
      <tbody>
        <tr
          v-for="row in rows"
          :key="row.key"
          :class="{ differs: row.differs, 'is-note': row.key === 'note' }"
        >
          <th scope="row">{{ row.label }}</th>
          <td class="diff-out">{{ row.outgoing }}</td>
          <td
            v-for="(value, index) in row.incoming"
            :key="incoming[index]?.id ?? index"
            :class="{ 'cell-diff': value !== row.outgoing }"
          >{{ value }}</td>
        </tr>
      </tbody>
    </table>
    <p class="diff-legend">
      <span class="legend-chip">高亮</span> = 与交出方不同；备注一栏始终完整展示。
    </p>
  </div>
</template>
