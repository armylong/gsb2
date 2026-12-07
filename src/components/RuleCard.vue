<script setup lang="ts">
import { computed, ref } from 'vue'
import type { ColorKey, RuleId } from '../types'
import { COLOR_ORDER, PALETTE, RULES, glazeCell } from '../domain/colors'

const props = defineProps<{ modelValue: RuleId }>()
const emit = defineEmits<{ 'update:modelValue': [RuleId] }>()

const demoDye1 = ref<ColorKey>('yellow')
const demoDye2 = ref<ColorKey>('blue')

const rule = computed(() => RULES[props.modelValue])

const tableValue = (base: ColorKey, dye: ColorKey): ColorKey =>
  rule.value.mix(base, dye)

const twoStep = computed(() => rule.value.mix(rule.value.mix('white', demoDye1.value), demoDye2.value))
const direct = computed(() => rule.value.mix('white', demoDye2.value))
const same = computed(() => twoStep.value === direct.value)

function swatch(k: ColorKey) {
  return { backgroundColor: PALETTE[k].hex }
}
</script>

<template>
  <section class="rule-card">
    <h3>课堂颜色映射</h3>
    <div class="rule-tabs" role="radiogroup" aria-label="颜色映射方案">
      <button
        v-for="r in [RULES.subtractive, RULES.glaze, RULES.cover]"
        :key="r.id"
        type="button"
        role="radio"
        :aria-checked="modelValue === r.id"
        :class="['rule-tab', { active: modelValue === r.id }]"
        @click="emit('update:modelValue', r.id)"
      >
        <strong>{{ r.name }}</strong>
        <span>{{ r.short }}</span>
      </button>
    </div>

    <p class="rule-desc">{{ rule.description }}</p>

    <!-- 两次入缸 vs 直接第二种染料 -->
    <div class="demo-box">
      <div class="demo-controls">
        <label>
          第一缸
          <select v-model="demoDye1">
            <option v-for="c in COLOR_ORDER.filter((c) => c !== 'white')" :key="c" :value="c">
              {{ PALETTE[c].name }}
            </option>
          </select>
        </label>
        <span class="arrow">→</span>
        <label>
          第二缸
          <select v-model="demoDye2">
            <option v-for="c in COLOR_ORDER.filter((c) => c !== 'white')" :key="c" :value="c">
              {{ PALETTE[c].name }}
            </option>
          </select>
        </label>
      </div>
      <div class="demo-paths">
        <div class="demo-path">
          <span class="path-title">连着两次入缸</span>
          <span class="chips">
            <i class="chip" :style="swatch('white')">白</i>
            <i class="chip" :style="swatch(demoDye1)">{{ PALETTE[demoDye1].name }}</i>
            <i class="chip" :style="swatch(demoDye2)">{{ PALETTE[demoDye2].name }}</i>
          </span>
          <i class="chip result" :style="swatch(twoStep)">{{ PALETTE[twoStep].name }}</i>
        </div>
        <div class="demo-path">
          <span class="path-title">白布直接进第二缸</span>
          <span class="chips">
            <i class="chip" :style="swatch('white')">白</i>
            <i class="chip" :style="swatch(demoDye2)">{{ PALETTE[demoDye2].name }}</i>
          </span>
          <i class="chip result" :style="swatch(direct)">{{ PALETTE[direct].name }}</i>
        </div>
      </div>
      <p :class="['demo-verdict', { same }]">
        {{ same ? '两条路径结果相同' : `结果不同：差在第一缸留下的「${PALETTE[demoDye1].name}」成分` }}
      </p>
    </div>

    <!-- 查表：行=入缸前色，列=染料 -->
    <details class="table-details">
      <summary>展开完整查表（行＝入缸前色，列＝当次染料）</summary>
      <div class="table-scroll">
        <table class="mix-table">
          <thead>
            <tr>
              <th>前＼染</th>
              <th v-for="dye in COLOR_ORDER" :key="dye">
                <span class="th-swatch" :style="swatch(dye)"></span>{{ PALETTE[dye].name }}
              </th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="base in COLOR_ORDER" :key="base">
              <th>
                <span class="th-swatch" :style="swatch(base)"></span>{{ PALETTE[base].name }}
              </th>
              <td
                v-for="dye in COLOR_ORDER"
                :key="dye"
                :class="{ asymmetric: modelValue === 'glaze' && glazeCell(base, dye) !== glazeCell(dye, base) }"
              >
                <span class="cell-swatch" :style="swatch(tableValue(base, dye))"></span>
                {{ PALETTE[tableValue(base, dye)].name }}
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <p v-if="modelValue === 'glaze'" class="table-note">橙色底纹标出顺序不对称的格子：横看竖看颜色不一样。</p>
    </details>
  </section>
</template>

<style scoped>
.rule-card {
  background: #fffdf7;
  border: 1px solid #e2dccd;
  border-radius: 10px;
  padding: 12px 14px;
}
h3 {
  margin: 0 0 8px;
  font-size: 15px;
}
.rule-tabs {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 8px;
}
.rule-tab {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 8px;
  border: 1.5px solid #d8d2c6;
  border-radius: 8px;
  background: #fff;
  cursor: pointer;
  text-align: left;
  font-size: 12px;
  color: #5c554b;
}
.rule-tab strong {
  font-size: 13px;
  color: #2b2620;
}
.rule-tab.active {
  border-color: #0b6bcb;
  background: #eef5fc;
}
.rule-desc {
  font-size: 12.5px;
  line-height: 1.6;
  color: #4a443c;
  margin: 10px 0;
}
.demo-box {
  border: 1px dashed #c9c0b0;
  border-radius: 8px;
  padding: 10px;
  background: #fbf8f0;
}
.demo-controls {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 12.5px;
}
.demo-controls select {
  margin-left: 4px;
}
.arrow {
  color: #8a8175;
}
.demo-paths {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 10px;
  margin: 10px 0 6px;
}
.demo-path {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  font-size: 12px;
}
.path-title {
  width: 100%;
  color: #5c554b;
}
.chip {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 30px;
  height: 26px;
  padding: 0 6px;
  border-radius: 13px;
  border: 1px solid rgba(0, 0, 0, 0.18);
  font-style: normal;
  font-size: 12px;
  color: #2b2620;
}
.chip.result {
  font-weight: 700;
  outline: 2px solid #0b6bcb;
}
.demo-verdict {
  margin: 4px 0 0;
  font-size: 12.5px;
  font-weight: 600;
  color: #b85c00;
}
.demo-verdict.same {
  color: #3f7d4d;
}
.table-details {
  margin-top: 10px;
  font-size: 12.5px;
}
.table-details summary {
  cursor: pointer;
  color: #0b6bcb;
}
.table-scroll {
  overflow-x: auto;
  margin-top: 8px;
}
.mix-table {
  border-collapse: collapse;
  font-size: 11.5px;
  white-space: nowrap;
}
.mix-table th,
.mix-table td {
  border: 1px solid #d8d2c6;
  padding: 4px 6px;
  text-align: center;
}
.mix-table thead th {
  background: #f1ece1;
}
.mix-table tbody th {
  background: #f7f3ea;
  text-align: left;
}
.th-swatch,
.cell-swatch {
  display: inline-block;
  width: 12px;
  height: 12px;
  border-radius: 3px;
  border: 1px solid rgba(0, 0, 0, 0.2);
  margin-right: 4px;
  vertical-align: -1px;
}
.mix-table td.asymmetric {
  background: #fdecd4;
}
.table-note {
  font-size: 11.5px;
  color: #8a8175;
  margin: 6px 0 0;
}
</style>
