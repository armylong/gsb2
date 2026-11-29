<script setup lang="ts">
import { computed } from 'vue'
import { Frac, reduce } from '../lib/frac'

const props = defineProps<{
  value: Frac
  mixed?: boolean      // 大于 1 时显示带分数
  svg?: boolean        // 在 SVG 里用 <text> 渲染
}>()

/** 拆成 [整数, 分子, 分母] */
const p = computed(() => {
  const r = reduce(props.value)
  if (r.n === 0) return { whole: 0, num: 0, den: 1 }
  if (!props.mixed || Math.abs(r.n) < r.d) return { whole: 0, num: r.n, den: r.d }
  const whole = Math.trunc(r.n / r.d)
  return { whole, num: r.n - whole * r.d, den: r.d }
})

const plain = computed(() => {
  if (p.value.num === 0) return String(p.value.whole)
  if (p.value.whole === 0) return `${p.value.num}/${p.value.den}`
  return `${p.value.whole}又${p.value.num}/${p.value.den}`
})
</script>

<template>
  <!-- SVG 场景：简单文本，保证坐标精确可控 -->
  <text v-if="svg" class="frac-text-svg"><tspan>{{ plain }}</tspan></text>

  <!-- HTML 场景：竖式分数排版 -->
  <span v-else class="frac" :class="{ 'frac--zero': p.num === 0 && p.whole === 0 }">
    <template v-if="p.whole !== 0">
      <span class="frac__whole">{{ p.whole }}</span>
    </template>
    <span v-if="p.num !== 0" class="frac__stack">
      <span class="frac__num">{{ p.num }}</span>
      <span class="frac__bar"></span>
      <span class="frac__den">{{ p.den }}</span>
    </span>
    <span v-else-if="p.whole === 0" class="frac__whole">0</span>
  </span>
</template>

<style scoped>
.frac {
  display: inline-flex;
  align-items: center;
  gap: 1px;
  line-height: 1;
  vertical-align: middle;
  font-variant-numeric: tabular-nums;
}
.frac__stack {
  display: inline-flex;
  flex-direction: column;
  align-items: center;
  font-size: 0.82em;
}
.frac__num,
.frac__den {
  padding: 0 2px;
}
.frac__bar {
  width: 100%;
  border-top: 1.5px solid currentColor;
  margin: 1px 0;
}
.frac__whole {
  font-size: 1em;
}
.frac-text-svg {
  font-family: ui-serif, 'Songti SC', 'Times New Roman', serif;
}
</style>
