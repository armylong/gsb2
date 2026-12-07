<script setup lang="ts">
import { computed } from 'vue'
import type { useWorkbook } from '../state/workbook'

const props = defineProps<{ wb: ReturnType<typeof useWorkbook> }>()
const wb = props.wb

const cycles = computed(() => wb.report.value.cycles)

function focusCycle(id: number): void {
  wb.setCycle(id)
}

function clearCycleFocus(): void {
  wb.setCycle(null)
}

const selected = computed(() => wb.selectedCycleId.value)
</script>

<template>
  <section class="panel cycle-panel">
    <header class="panel-head">
      <div>
        <h2>环形引用</h2>
        <p class="sub">
          <template v-if="cycles.length === 0">目前没有环。公式互相指来指去时，这里会列出绕成圈的所有格子。</template>
          <template v-else>{{ cycles.length }} 个环 · 点一个环，网格会跳到它的第一格</template>
        </p>
      </div>
      <button v-if="selected !== null" class="ghost small nowrap" @click="clearCycleFocus">取消定位</button>
    </header>

    <ul v-if="cycles.length" class="cycle-list">
      <li
        v-for="c in cycles"
        :key="c.id"
        class="cycle-item"
        :class="{ active: selected === c.id }"
        @click="focusCycle(c.id)"
      >
        <div class="cycle-title">
          <span class="cycle-dot">⟳</span>
          <strong>环 #{{ c.id }}</strong>
          <span class="members">{{ c.members.length }} 格</span>
        </div>
        <div class="cycle-chain">
          <template v-for="(k, i) in c.path" :key="i">
            <span class="chain-node">{{ k }}</span>
            <span v-if="i < c.path.length - 1" class="chain-arrow">→</span>
          </template>
          <span class="chain-close">↩</span>
        </div>
        <div class="cycle-hint">改掉其中任意一格的原值或公式，整圈就会恢复。</div>
      </li>
    </ul>

    <div v-else class="no-cycle">
      <p>没有环。</p>
      <p class="sub">可以试试在样例里让 E2、D2 互相引用，或把公式往会引用自身上方的方向填。</p>
    </div>
  </section>
</template>
