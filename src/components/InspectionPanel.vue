<script setup lang="ts">
import { computed } from 'vue'
import type { Breakpoints, FrameId, TierName } from '../types'
import type { CardRuntime } from '../lib/registry'
import { TIER_LABEL } from '../lib/card-css'

const props = defineProps<{
  reports: Partial<Record<FrameId, CardRuntime>>
  bp: Breakpoints
  locatedKey: string
}>()

const emit = defineEmits<{ locate: [frame: FrameId, cardId: string] }>()

const FRAME_META: Record<FrameId, { name: string; query: string; tone: string }> = {
  outer: { name: '外层容器卡片', query: '@container', tone: '#2f6fed' },
  inner: { name: '内层嵌套卡片', query: '@container', tone: '#e8590c' },
  viewport: { name: '对照组卡片', query: '@media', tone: '#7048e8' },
}
const ORDER: FrameId[] = ['outer', 'inner', 'viewport']

const rows = computed(() =>
  ORDER.map((frame) => {
    const r = props.reports[frame]
    return { frame, meta: FRAME_META[frame], r }
  }),
)

function rangeText(tier: TierName): string {
  if (tier === 'compact') return `[0, ${props.bp.b1})`
  if (tier === 'comfy') return `[${props.bp.b1}, ${props.bp.b2})`
  return `[${props.bp.b2}, ∞)`
}
</script>

<template>
  <div class="insp">
    <div class="insp__summary">
      <span class="insp__count">
        共 {{ ORDER.length }} 枚卡片，
        <strong :class="{ bad: rows.some((x) => x.r?.hasOverflow) }">
          {{ rows.filter((x) => x.r?.hasOverflow).length }} 枚发生内容挤压
        </strong>
      </span>
      <span class="insp__tip">点击检查行可定位到对应卡片并闪烁；定位不会抢走当前输入焦点</span>
    </div>

    <div class="insp__table" role="table" aria-label="卡片检查区">
      <div class="insp__tr insp__tr--head" role="row">
        <span role="columnheader">卡片 / 查询方式</span>
        <span role="columnheader">实测宽度</span>
        <span role="columnheader">命中区间</span>
        <span role="columnheader">当前档位</span>
        <span role="columnheader">挤压</span>
        <span role="columnheader">操作</span>
      </div>

      <div
        v-for="row in rows"
        :key="row.frame"
        class="insp__tr"
        :class="{
          'is-overflow': row.r?.hasOverflow,
          'is-located': row.r && locatedKey === `${row.frame}:${row.r.cardId}`,
        }"
        role="row"
      >
        <span role="cell" class="insp__name">
          <i class="insp__dot" :style="{ background: row.meta.tone }"></i>
          <span>
            <strong>{{ row.meta.name }}</strong>
            <em>{{ row.meta.query }}</em>
          </span>
        </span>
        <span role="cell" class="insp__w">{{ row.r ? Math.round(row.r.width) : '—' }} px</span>
        <span role="cell" class="insp__range">{{ row.r ? rangeText(row.r.tier) : '—' }}</span>
        <span role="cell">
          <span v-if="row.r" class="insp__tier" :data-tier="row.r.tier">{{ TIER_LABEL[row.r.tier] }}</span>
          <span v-else>—</span>
        </span>
        <span role="cell">
          <span v-if="row.r" class="insp__flag" :data-bad="row.r.hasOverflow">
            {{ row.r.hasOverflow ? '是 ⚠' : '否' }}
          </span>
          <span v-else>—</span>
        </span>
        <span role="cell">
          <button
            type="button"
            class="insp__btn"
            :disabled="!row.r"
            @click="row.r && emit('locate', row.frame, row.r.cardId)"
          >
            定位
          </button>
        </span>
      </div>
    </div>
  </div>
</template>

<style scoped>
.insp {
  border: 1px solid #d8deea;
  border-radius: 12px;
  background: #fbfcfe;
  padding: 12px 14px;
}
.insp__summary {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 14px;
  font-size: 12.5px;
  color: #4c566a;
  margin-bottom: 10px;
}
.insp__count strong { color: #177245; }
.insp__count strong.bad { color: #c92a2a; }
.insp__tip { color: #8590a2; }
.insp__table {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.insp__tr {
  display: grid;
  grid-template-columns: 1.5fr 0.8fr 1fr 1.3fr 0.6fr 0.6fr;
  gap: 8px;
  align-items: center;
  padding: 7px 10px;
  border-radius: 9px;
  font-size: 12.5px;
  background: #fff;
  border: 1px solid #e6eaf2;
}
.insp__tr--head {
  background: #f1f4fa;
  font-weight: 700;
  color: #5b6678;
  font-size: 11.5px;
}
.insp__tr.is-overflow {
  border-color: #ffa8a8;
  background: #fff7f7;
}
.insp__tr.is-located {
  box-shadow: 0 0 0 3px rgba(255, 159, 28, 0.45);
}
.insp__name {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.insp__name strong { display: block; font-size: 12.5px; }
.insp__name em {
  display: block;
  font-style: normal;
  font-size: 11px;
  color: #8590a2;
}
.insp__dot {
  width: 10px;
  height: 10px;
  border-radius: 50%;
  flex: 0 0 auto;
}
.insp__w { font-variant-numeric: tabular-nums; font-weight: 700; }
.insp__range { font-variant-numeric: tabular-nums; color: #5b6678; }
.insp__tier {
  padding: 2px 8px;
  border-radius: 999px;
  font-weight: 700;
  font-size: 11.5px;
  white-space: nowrap;
}
.insp__tier[data-tier='compact'] { background: #f1f3f7; color: #4c566a; }
.insp__tier[data-tier='comfy'] { background: #e3f7ec; color: #177245; }
.insp__tier[data-tier='wide'] { background: #f0ebff; color: #5f3dc4; }
.insp__flag[data-bad='true'] {
  color: #c92a2a;
  font-weight: 700;
}
.insp__flag[data-bad='false'] { color: #177245; }
.insp__btn {
  padding: 4px 10px;
  border: 1px solid #c2cad8;
  border-radius: 8px;
  background: #fff;
  font: inherit;
  font-size: 12px;
  cursor: pointer;
}
.insp__btn:hover:not(:disabled) { border-color: #2f6fed; color: #2f6fed; }
.insp__btn:disabled { opacity: 0.45; cursor: not-allowed; }
@media (max-width: 980px) {
  .insp__tr { grid-template-columns: 1.4fr 0.8fr 1fr 0.6fr 0.6fr; }
  .insp__tr span:nth-child(3) { display: none; }
  .insp__tr--head span:nth-child(3) { display: none; }
}
</style>
