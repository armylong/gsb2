<script setup lang="ts">
import { computed } from 'vue'
import ClockFace from './ClockFace.vue'
import {
  chooseCandidate,
  selectedDecision,
  selectedEvent,
  selectedResolution,
  state,
} from '../store'
import { SITES } from '../data/sample'
import type { TimeCandidate } from '../types'

interface ClockGroup {
  key: string
  title: string
  tag: string
  tagClass: string
  utcMs: number
  chosen: boolean
  candidateKey?: string
  actionable: boolean
  note?: string
}

const groups = computed<ClockGroup[]>(() => {
  const r = selectedResolution.value
  if (!r) return []
  const d = selectedDecision.value

  if (r.status === 'invalid') {
    if (d?.type === 'correct' && d.correctionUtcMs != null) {
      return [
        {
          key: 'correction',
          title: '人工补正后的时刻',
          tag: '已补正',
          tagClass: 'badge-violet',
          utcMs: d.correctionUtcMs,
          chosen: true,
          actionable: false,
          note: d.correctionNote,
        },
      ]
    }
    return []
  }

  return r.candidates.map((c: TimeCandidate, i: number) => {
    const isAmbiguous = r.status === 'ambiguous'
    const chosen = d?.type === 'choose' && d.chosenCandidateKey === c.key
    return {
      key: c.key,
      title: isAmbiguous ? `候选 ${i + 1} / 2 · ${c.label}` : c.label,
      tag: chosen ? '已选定' : isAmbiguous ? `候选 ${i + 1}` : '确定时刻',
      tagClass: chosen ? 'badge-green' : isAmbiguous ? 'badge-amber' : 'badge-blue',
      utcMs: c.utcMs,
      chosen,
      candidateKey: c.key,
      actionable: isAmbiguous,
      note: c.kind === 'ambiguous-earlier' ? '回拨前：钟点第一次出现（夏令时偏移）' : c.kind === 'ambiguous-later' ? '回拨后：钟点第二次出现（标准时偏移）' : undefined,
    }
  })
})

const isInvalidPending = computed(
  () => selectedResolution.value?.status === 'invalid' && selectedDecision.value?.type !== 'correct',
)

const notationText: Record<string, string> = {
  'naive-clock': '钟面记录（无时区）',
  'offset-timestamp': '带偏移时间戳',
  'utc-timestamp': 'UTC 统一时间戳',
}

const siteName = computed(() => SITES[selectedEvent.value.siteId].stationName)

function pick(g: ClockGroup): void {
  if (g.candidateKey) chooseCandidate(selectedEvent.value.id, g.candidateKey)
}
</script>

<template>
  <section class="card" aria-label="两地时钟与统一时间">
    <div class="card-head">
      <h2 class="card-title">
        <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
          <circle cx="12" cy="12" r="9" />
          <path d="M12 7v5l3 2" />
        </svg>
        三地时钟对照
      </h2>
      <span class="card-desc">所有钟面均由同一个绝对时刻换算；切换显示时区只改标签，不改位置</span>
      <span class="spacer" />
      <span class="badge badge-gray">{{ siteName }} · 第 {{ selectedEvent.lineNo }} 行</span>
    </div>

    <div class="card-body">
      <div v-if="isInvalidPending" class="banner banner-critical" style="margin-bottom: 12px">
        <span class="banner-icon">⚠</span>
        <span>
          这条记录的钟面时间在 {{ selectedResolution?.zone }} <b>根本不存在</b>（换钟跳过的一小时），
          没有可显示的真实时刻。请在下方「核对工作台」中人工补正。
        </span>
      </div>

      <div v-if="groups.length" class="clock-groups">
        <div
          v-for="g in groups"
          :key="g.key"
          class="clock-group"
          :class="{ 'is-chosen': g.chosen, 'is-candidate': g.actionable && !g.chosen }"
        >
          <div class="clock-group-head">
            <span class="badge" :class="g.tagClass">{{ g.tag }}</span>
            <strong style="font-size: 12.5px">{{ g.title }}</strong>
            <span class="spacer" style="flex: 1" />
            <button
              v-if="g.actionable"
              class="btn btn-sm"
              :class="g.chosen ? 'btn-good' : 'btn-primary'"
              @click="pick(g)"
            >
              {{ g.chosen ? '✓ 已选此候选' : '选定此候选' }}
            </button>
          </div>
          <div class="clock-triplet">
            <ClockFace :utc-ms="g.utcMs" zone="UTC" label="统一时间 UTC" utc-face />
            <ClockFace :utc-ms="g.utcMs" :zone="state.settings.zoneA" :label="`甲站 · ${SITES.A.stationName}`" />
            <ClockFace :utc-ms="g.utcMs" :zone="state.settings.zoneB" :label="`乙站 · ${SITES.B.stationName}`" />
          </div>
          <div v-if="g.note" class="card-desc" style="margin-top: 8px">{{ g.note }}</div>
          <div v-if="g.note && g.key === groups[1]?.key" class="card-desc" style="margin-top: 2px">
            两个候选相差正好 1 小时；原始日志只有一个钟面写法，需要结合上下文选定。
          </div>
        </div>
      </div>

      <div v-else-if="!isInvalidPending" class="empty-state">该事件暂无可用时刻</div>

      <div class="raw-record" :class="selectedEvent.siteId === 'A' ? 'site-A' : 'site-B'">
        <div class="rr-line">
          <span class="badge" :class="selectedEvent.siteId === 'A' ? 'badge-blue' : 'badge-orange'">
            {{ SITES[selectedEvent.siteId].shortName }} 原始记录
          </span>
          <span class="badge badge-gray">{{ notationText[selectedEvent.notation] }}</span>
          <span class="rr-text">{{ selectedEvent.raw }}</span>
        </div>
        <div class="rr-obs">观测事项：{{ selectedEvent.observation }}</div>
      </div>
    </div>
  </section>
</template>
