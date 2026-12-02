<script setup lang="ts">
import { computed } from 'vue'
import { useStore } from '../store/useStore'
import { fmtRange } from '../domain/geometry'

const store = useStore()
const { state, segmentById, runById, boxById, alternativesOf, selectSegment } = store

const seg = computed(() => segmentById(state.selectedSegmentId))
const run = computed(() => (seg.value ? runById(seg.value.runId) : null))
const box = computed(() => (seg.value ? boxById(seg.value.boxId) : null))
const alts = computed(() => (seg.value ? alternativesOf(seg.value) : []))
</script>

<template>
  <section class="panel">
    <h2>段详情 · 深度与箱格换算</h2>
    <div v-if="!seg" class="muted">
      在左侧深度轴或右侧箱格点任一色块，这里会显示它对应的钻孔起止深度和箱号格位。
    </div>
    <dl v-else class="detail">
      <div><dt>段编号</dt><dd>{{ seg.id }} <span v-if="seg.isReplacement" class="tag">补取芯</span></dd></div>
      <div><dt>所属回次</dt><dd>{{ run?.name }}</dd></div>
      <div><dt>钻孔深度</dt><dd class="num">{{ fmtRange(seg) }}（浅端 {{ seg.from.toFixed(2) }} m / 深端 {{ seg.to.toFixed(2) }} m）</dd></div>
      <div><dt>实物位置</dt><dd>{{ box?.name }} · 第 {{ seg.cellIndex }} 格 · {{ box?.direction === 'rtl' ? '该箱从右往左排放' : '该箱从左往右排放' }}</dd></div>
      <div v-if="seg.note"><dt>备注</dt><dd>{{ seg.note }}</dd></div>
    </dl>

    <div v-if="seg" class="alts">
      <h3>同深度的其他记录（严格重叠才列，相接不算）</h3>
      <p v-if="alts.length === 0" class="muted">无重叠替代样本。</p>
      <ul v-else>
        <li v-for="a in alts" :key="a.id">
          <button class="link-btn" @click="selectSegment(a.id)">
            {{ a.id }}{{ a.isReplacement ? '（补取芯）' : '' }} · {{ fmtRange(a) }}
            → {{ boxById(a.boxId)?.name }} 第 {{ a.cellIndex }} 格
          </button>
        </li>
      </ul>
    </div>
  </section>
</template>

<style scoped>
.detail {
  display: grid;
  gap: 8px;
  margin: 0;
}
.detail > div {
  display: grid;
  grid-template-columns: 84px 1fr;
  gap: 8px;
}
dt {
  color: var(--text-muted);
  font-size: 12px;
}
dd {
  margin: 0;
}
.num {
  font-variant-numeric: tabular-nums;
}
.alts {
  margin-top: 14px;
  border-top: 1px solid var(--gridline);
  padding-top: 10px;
}
.alts h3 {
  font-size: 13px;
  margin: 0 0 8px;
  color: var(--text-secondary);
}
.alts ul {
  margin: 0;
  padding-left: 18px;
  display: grid;
  gap: 6px;
}
.link-btn {
  border: none;
  background: none;
  padding: 0;
  color: var(--series-1);
  text-align: left;
  border-radius: 4px;
}
.link-btn:hover {
  text-decoration: underline;
  background: none;
}
</style>
