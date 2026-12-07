<script setup lang="ts">
import { computed } from 'vue'
import type { PatternDef, ReorderResult } from '../types'
import { PALETTE } from '../domain/colors'
import { dismissReorderReport } from '../store'

const props = defineProps<{
  pattern: PatternDef
  report: ReorderResult
}>()

const changedWithNames = computed(() =>
  props.report.changed.map((c) => ({
    ...c,
    fromName: PALETTE[c.from].name,
    toName: PALETTE[c.to].name,
    fromHex: PALETTE[c.from].hex,
    toHex: PALETTE[c.to].hex,
  })),
)

const direction = computed(() =>
  props.report.toIndex < props.report.fromIndex ? '前移' : '后移',
)
</script>

<template>
  <section class="reorder-report" role="status">
    <header>
      <h4>工序挪动结果（第 {{ report.fromIndex + 1 }} 步{{ direction }}到第 {{ report.toIndex + 1 }} 步）</h4>
      <button type="button" class="link-btn" @click="dismissReorderReport">收起</button>
    </header>

    <div v-if="report.anomalies.length" class="report-block warn">
      <p class="block-title">⚠ 需要蜡封却从没盖上蜡的区域（{{ report.anomalies.length }} 处）</p>
      <ul>
        <li v-for="(a, i) in report.anomalies" :key="i">{{ a.detail }}</li>
      </ul>
    </div>
    <div v-else class="report-block ok">
      <p class="block-title">✓ 重排后没有出现“该保护却没盖蜡”的区域</p>
    </div>

    <div class="report-block">
      <p class="block-title">
        最终成品色差（{{ report.changed.length }} 个区域变色，其余 {{ pattern.regions.length - report.changed.length }} 个不变）
      </p>
      <ul v-if="changedWithNames.length" class="diff-list">
        <li v-for="c in changedWithNames" :key="c.regionId">
          <strong>{{ c.regionNo }} 号区</strong>
          <i class="diff-chip" :style="{ background: c.fromHex }">{{ c.fromName }}</i>
          <span class="diff-arrow">→</span>
          <i class="diff-chip" :style="{ background: c.toHex }">{{ c.toName }}</i>
        </li>
      </ul>
      <p v-else class="no-diff">虽然工序顺序变了，但每个区域最终颜色都和修改前一致。</p>
    </div>
  </section>
</template>

<style scoped>
.reorder-report {
  border: 1.5px solid #d9b38c;
  border-radius: 10px;
  background: #fff8ee;
  padding: 10px 12px;
  font-size: 12.5px;
}
header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
}
h4 {
  margin: 0;
  font-size: 13.5px;
}
.link-btn {
  border: none;
  background: none;
  color: #0b6bcb;
  cursor: pointer;
  font-size: 12px;
  padding: 0;
}
.report-block {
  margin-top: 8px;
}
.block-title {
  margin: 0 0 4px;
  font-weight: 700;
}
.report-block.warn {
  color: #8a4b1f;
}
.report-block.warn ul {
  margin: 4px 0 0;
  padding-left: 18px;
  line-height: 1.7;
}
.report-block.ok {
  color: #3f7d4d;
}
.diff-list {
  list-style: none;
  margin: 4px 0 0;
  padding: 0;
  display: flex;
  flex-wrap: wrap;
  gap: 6px 14px;
}
.diff-list li {
  display: flex;
  align-items: center;
  gap: 5px;
}
.diff-chip {
  font-style: normal;
  padding: 1px 8px;
  border-radius: 10px;
  border: 1px solid rgba(0, 0, 0, 0.2);
  font-size: 11.5px;
}
.diff-arrow {
  color: #8a8175;
}
.no-diff {
  margin: 4px 0 0;
  color: #5c554b;
}
</style>
