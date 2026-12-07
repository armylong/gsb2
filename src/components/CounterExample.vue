<script setup lang="ts">
import { computed } from 'vue'
import { sortItems } from '../domain/sort'
import { COUNTEREXAMPLE_ITEMS } from '../domain/seed'
import type { TiePolicy } from '../domain/types'

const props = defineProps<{ tiePolicy: TiePolicy }>()

const lit = computed(() => sortItems(COUNTEREXAMPLE_ITEMS, 'literal', [], props.tiePolicy))
const num = computed(() => sortItems(COUNTEREXAMPLE_ITEMS, 'numeric', [], props.tiePolicy))

const rows = computed(() =>
  COUNTEREXAMPLE_ITEMS.map((it) => ({
    code: it.code,
    label: it.label,
    lit: lit.value.positionById[it.id] + 1,
    num: num.value.positionById[it.id] + 1
  }))
)
</script>

<template>
  <div class="panel">
    <h2>内置反例: 两种规则各有一个"第一名"</h2>
    <p class="muted" style="font-size: 12px; margin-top: 0">
      同一组资料, 字面规则下中间空格代码点最小, <span class="code-mono">{{ lit.ranked[0].code }}</span> 排第一;
      数字片段规则跳过空格按数值, <span class="code-mono">{{ num.ranked[0].code }}</span> 排第一。导出的 Markdown
      样稿末尾自带这张对照表。
    </p>
    <table>
      <thead>
        <tr>
          <th>编号</th>
          <th>短标签</th>
          <th>字面对应位次</th>
          <th>数字片段位次</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="r in rows" :key="r.code">
          <td class="code-mono">{{ r.code }}</td>
          <td>{{ r.label }}</td>
          <td>
            <span class="badge" :class="r.lit === 1 ? 'up' : ''">{{ r.lit }}{{ r.lit === 1 ? ' 🏆' : '' }}</span>
          </td>
          <td>
            <span class="badge" :class="r.num === 1 ? 'down' : ''">{{ r.num }}{{ r.num === 1 ? ' 🏆' : '' }}</span>
          </td>
        </tr>
      </tbody>
    </table>
  </div>
</template>
