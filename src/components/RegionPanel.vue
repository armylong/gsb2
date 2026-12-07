<script setup lang="ts">
import { computed } from 'vue'
import type { Frame, PatternDef, RegionTrace, RuleId, Step } from '../types'
import { PALETTE } from '../domain/colors'
import { traceRegion } from '../domain/engine'
import { selectGroup, selectRegions, setPreview, state } from '../store'

const props = defineProps<{
  pattern: PatternDef
  steps: Step[]
  frames: Frame[]
  ruleId: RuleId
  selectedIds: string[]
}>()

const selectedRegions = computed(() =>
  props.pattern.regions.filter((r) => props.selectedIds.includes(r.id)),
)

const selectedNos = computed(() => selectedRegions.value.map((r) => r.no).sort((a, b) => a - b))

const groupStats = computed(() =>
  props.pattern.groups.map((g) => ({
    name: g,
    total: props.pattern.regions.filter((r) => r.group === g).length,
    picked: props.pattern.regions.filter(
      (r) => r.group === g && props.selectedIds.includes(r.id),
    ).length,
  })),
)

const traceId = computed(() => (props.selectedIds.length === 1 ? props.selectedIds[0] : null))

const trace = computed<RegionTrace | null>(() => {
  if (!traceId.value) return null
  return traceRegion(props.pattern, props.ruleId, props.steps, props.frames, traceId.value)
})

const traceRegionDef = computed(() =>
  traceId.value ? props.pattern.regions.find((r) => r.id === traceId.value) : null,
)

const kindLabel: Record<string, { text: string; cls: string }> = {
  start: { text: '布底', cls: 'k-start' },
  colored: { text: '上色', cls: 'k-colored' },
  protected: { text: '保护', cls: 'k-protected' },
  exposed: { text: '露出', cls: 'k-exposed' },
  skipped: { text: '跳过', cls: 'k-skipped' },
}

function jumpTo(stepIndex: number) {
  setPreview(stepIndex)
}
</script>

<template>
  <section class="region-panel">
    <h3>区域与选区</h3>

    <div class="group-chips">
      <button
        v-for="g in groupStats"
        :key="g.name"
        type="button"
        class="group-chip"
        :title="`点按全选「${g.name}」，Shift 增减`"
        @click="selectGroup(g.name)"
        @click.shift="selectGroup(g.name, true)"
      >
        {{ g.name }}
        <span class="chip-stat">{{ g.picked }}/{{ g.total }}</span>
      </button>
    </div>

    <div class="selection-box">
      <template v-if="selectedRegions.length">
        <p class="sel-title">
          当前选区（{{ selectedRegions.length }} 区）
          <button type="button" class="link-btn" @click="selectRegions([])">清空</button>
        </p>
        <p class="sel-nos">{{ selectedNos.join('、') }}</p>
        <ul class="sel-thin">
          <li v-for="r in selectedRegions.filter((x) => x.thin)" :key="r.id">
            {{ r.no }} 号属于细区「{{ r.group }}」，可在画布上放大后单独点选
          </li>
        </ul>
      </template>
      <p v-else class="sel-empty">在画布上点一个区，或按住画圈圈选同组的区；也可以点上面的组名整组选择。</p>
    </div>

    <!-- 单区溯源 -->
    <div v-if="trace && traceRegionDef" class="trace-box">
      <h4>
        {{ traceRegionDef.no }} 号区溯源
        <span class="trace-final">
          成品色
          <i class="mini-chip" :style="{ background: PALETTE[trace.finishedColor].hex }">
            {{ PALETTE[trace.finishedColor].name }}
          </i>
          <em v-if="trace.finalWaxed">当前仍带蜡</em>
        </span>
      </h4>
      <ol class="trace-list">
        <li
          v-for="(ev, i) in trace.events"
          :key="i"
          :class="['trace-event', kindLabel[ev.kind].cls]"
        >
          <button
            type="button"
            class="trace-jump"
            :disabled="ev.stepIndex < 0 || state.previewStepIndex === ev.stepIndex"
            @click="jumpTo(ev.stepIndex)"
          >
            <span class="kind">{{ kindLabel[ev.kind].text }}</span>
            <span class="detail">{{ ev.detail }}</span>
          </button>
        </li>
      </ol>
    </div>
    <p v-else class="trace-hint">只选中一个区时，这里会沿工序列出它每一步的上色、保护与露出记录。</p>
  </section>
</template>

<style scoped>
.region-panel {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
h3 {
  margin: 0;
  font-size: 15px;
}
.group-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.group-chip {
  padding: 4px 10px;
  border-radius: 14px;
  border: 1px solid #c9c0b0;
  background: #fff;
  font-size: 12.5px;
  cursor: pointer;
}
.group-chip:hover {
  border-color: #0b6bcb;
}
.chip-stat {
  color: #8a8175;
  margin-left: 3px;
}
.selection-box {
  border: 1px solid #e2dccd;
  border-radius: 8px;
  padding: 8px 10px;
  background: #fbf8f0;
  font-size: 12.5px;
}
.sel-title {
  margin: 0 0 4px;
  font-weight: 700;
  display: flex;
  justify-content: space-between;
  align-items: center;
}
.link-btn {
  border: none;
  background: none;
  color: #0b6bcb;
  cursor: pointer;
  font-size: 12px;
  padding: 0;
}
.sel-nos {
  margin: 0;
  line-height: 1.7;
  font-variant-numeric: tabular-nums;
}
.sel-thin {
  margin: 6px 0 0;
  padding-left: 16px;
  color: #8a6d3b;
  font-size: 11.5px;
  line-height: 1.5;
}
.sel-empty {
  margin: 0;
  color: #8a8175;
  line-height: 1.6;
}
.trace-box {
  border: 1px solid #cfe0f2;
  border-radius: 8px;
  padding: 10px;
  background: #f4f9fe;
}
.trace-box h4 {
  margin: 0 0 8px;
  font-size: 13.5px;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}
.trace-final {
  font-size: 12px;
  font-weight: 400;
  color: #5c554b;
  display: inline-flex;
  align-items: center;
  gap: 4px;
}
.trace-final em {
  color: #8a6d3b;
  font-style: normal;
}
.mini-chip {
  display: inline-flex;
  align-items: center;
  padding: 1px 8px;
  border-radius: 10px;
  border: 1px solid rgba(0, 0, 0, 0.2);
  font-style: normal;
  font-size: 11.5px;
}
.trace-list {
  margin: 0;
  padding: 0;
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.trace-jump {
  width: 100%;
  text-align: left;
  display: flex;
  gap: 8px;
  align-items: flex-start;
  background: #fff;
  border: 1px solid #dde5ee;
  border-radius: 6px;
  padding: 5px 8px;
  cursor: pointer;
  font-size: 12px;
  line-height: 1.5;
}
.trace-jump:disabled {
  cursor: default;
  border-color: #0b6bcb;
  background: #eef5fc;
}
.kind {
  flex: 0 0 auto;
  font-weight: 700;
  border-radius: 4px;
  padding: 0 5px;
  font-size: 11px;
  height: 18px;
  line-height: 18px;
  color: #fff;
}
.k-start .kind,
.k-colored .kind {
  background: #a03328;
}
.k-protected .kind {
  background: #8a6d3b;
}
.k-exposed .kind {
  background: #0b6bcb;
}
.k-skipped .kind {
  background: #7a7468;
}
.detail {
  color: #3a352d;
}
.trace-hint {
  font-size: 12px;
  color: #8a8175;
  margin: 0;
  line-height: 1.6;
}
</style>
