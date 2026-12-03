<script setup lang="ts">
import { computed } from 'vue';
import { betweenInfo, round3, tickProgress, topDigit, type BetweenInfo } from '../lib/counter';

const props = defineProps<{
  absPos: number;
  relValue: number;
  origin: number;
  readMode: 'relative' | 'absolute';
}>();

const STEP = 0.1;

const activeValue = computed(() =>
  props.readMode === 'relative' ? props.relValue : props.absPos,
);

const info = computed<BetweenInfo>(() => betweenInfo(activeValue.value));
const fine = computed(() => tickProgress(activeValue.value, STEP));

const digits = computed(() => [
  { place: 2, digit: topDigit(activeValue.value, 2), name: '百位' },
  { place: 1, digit: topDigit(activeValue.value, 1), name: '十位' },
  { place: 0, digit: topDigit(activeValue.value, 0), name: '个位' },
]);

function fmt1(v: number): string {
  return round3(v).toFixed(1);
}
</script>

<template>
  <section class="panel">
    <h2>读数</h2>
    <div class="readout-grid">
      <div class="readout" :class="{ active: readMode === 'relative' }">
        <div class="ro-title">相对读数（自当前零点起）</div>
        <div class="ro-value">
          <span v-if="relValue < 0" class="minus">−</span>{{ fmt1(Math.abs(relValue)) }}<span class="unit"> 格</span>
        </div>
        <div class="ro-sub">零点位于实际刻度 {{ fmt1(origin) }}</div>
      </div>
      <div class="readout" :class="{ active: readMode === 'absolute' }">
        <div class="ro-title">实际经过起始点的距离</div>
        <div class="ro-value">
          <span v-if="absPos < 0" class="minus">−</span>{{ fmt1(Math.abs(absPos)) }}<span class="unit"> 格</span>
        </div>
        <div class="ro-sub">起始点固定在刻度 0，不受置零影响</div>
      </div>
    </div>

    <h2>当前指针处各位轮的数字</h2>
    <div class="digit-row">
      <div v-for="d in digits" :key="d.place" class="digit-chip">
        <span class="chip-name">{{ d.name }}</span>
        <span class="chip-digit">{{ d.digit }}</span>
      </div>
      <div v-if="activeValue < 0" class="digit-chip sign-chip">
        <span class="chip-name">符号</span><span class="chip-digit">−</span>
      </div>
    </div>

    <h2>两格之间的位置（{{ readMode === 'relative' ? '相对读数' : '实际距离' }}）</h2>
    <div v-if="!info.between" class="between-ok">
      指针正压在整格刻度 <strong>{{ info.passedTick }}</strong> 上，没有余数。
    </div>
    <div v-else class="between-detail">
      <p>
        已过整格刻度 <strong class="teal">{{ info.passedTick }}</strong>，
        距下一格 <strong>{{ info.passedTick + 1 }}</strong> 还差
        <strong class="orange">{{ fmt1(info.remain) }} 格</strong>
        （已走该格的 {{ (info.fraction * 100).toFixed(0) }}%）。
      </p>
      <div class="bar">
        <div class="bar-fill" :style="{ width: `${info.fraction * 100}%` }"></div>
      </div>
      <p class="fine-line">
        <template v-if="fine.remain < 0.05">
          细刻线（每格 10 等分）：指针正压在小刻线 <strong class="teal">{{ fmt1(fine.passed) }}</strong> 上。
        </template>
        <template v-else>
          细刻线（每格 10 等分）：已过 <strong class="teal">{{ fmt1(fine.passed) }}</strong>，
          距下一条小刻线还差 <strong class="orange">{{ fine.remain.toFixed(1) }} 小格</strong>
          （1 小格 = 0.1 格）。
        </template>
      </p>
    </div>
  </section>
</template>

<style scoped>
.panel {
  background: #fffdf6;
  border: 1px solid #d8d1bd;
  border-radius: 12px;
  padding: 14px 16px;
}
h2 {
  font-size: 13px;
  color: #8a8170;
  margin: 14px 0 8px;
  font-weight: 700;
  letter-spacing: 0.04em;
}
h2:first-child {
  margin-top: 0;
}
.readout-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 10px;
}
.readout {
  border: 1px solid #d8d1bd;
  border-radius: 10px;
  padding: 10px 12px;
  background: #faf6ea;
}
.readout.active {
  border-color: #2a9d8f;
  box-shadow: 0 0 0 2px rgba(42, 157, 143, 0.18);
}
.ro-title {
  font-size: 12px;
  color: #6b6455;
}
.ro-value {
  font-size: 26px;
  font-family: ui-monospace, "SF Mono", monospace;
  font-weight: 700;
  color: #2f2a22;
  margin: 2px 0;
}
.ro-value .minus {
  color: #c0392b;
  margin-right: 2px;
}
.ro-value .unit {
  font-size: 13px;
  color: #8a8170;
  font-weight: 500;
}
.ro-sub {
  font-size: 11px;
  color: #9a927f;
}
.digit-row {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}
.digit-chip {
  display: flex;
  flex-direction: column;
  align-items: center;
  border: 1px solid #d8d1bd;
  border-radius: 8px;
  padding: 4px 12px;
  background: #faf6ea;
  min-width: 56px;
}
.chip-name {
  font-size: 11px;
  color: #8a8170;
}
.chip-digit {
  font-size: 22px;
  font-family: ui-monospace, monospace;
  font-weight: 700;
  color: #3d3830;
}
.sign-chip .chip-digit {
  color: #c0392b;
}
.between-ok {
  font-size: 13px;
  color: #4f7a6f;
  background: #eef7f4;
  border: 1px solid #bfe0d9;
  border-radius: 8px;
  padding: 8px 10px;
}
.between-detail p {
  font-size: 13px;
  margin: 4px 0;
  color: #3d3830;
  line-height: 1.6;
}
.teal {
  color: #2a9d8f;
}
.orange {
  color: #d35400;
}
.bar {
  height: 10px;
  border-radius: 6px;
  background: #ece5d3;
  overflow: hidden;
  margin: 6px 0;
}
.bar-fill {
  height: 100%;
  background: linear-gradient(90deg, #2a9d8f, #8ad0c5);
  transition: width 0.1s linear;
}
.fine-line {
  color: #6b6455;
  font-size: 12px;
}
</style>
