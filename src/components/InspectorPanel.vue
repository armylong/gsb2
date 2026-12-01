<script setup lang="ts">
import { computed, ref } from 'vue'
import { CORRECTION_PRESETS, SITES } from '../data/sample'
import {
  chooseCandidate,
  clearDecision,
  confirmPair,
  correctEvent,
  eventsById,
  pairRows,
  selectEvent,
  selectedDecision,
  selectedEvent,
  selectedResolution,
  state,
  staleDecisions,
} from '../store'
import { formatIsoUtc, formatWall, formatTimeShort, zonedParts } from '../lib/time'
import type { PairRowView } from '../lib/reconcile'

const customValue = ref('')
const customNote = ref('')

const staleReasons = computed(() => staleDecisions.value.find((d) => d.eventId === selectedEvent.value.id)?.reasons ?? [])

const relatedRows = computed<PairRowView[]>(() =>
  pairRows.value
    .filter((r) => r.aEventId === selectedEvent.value.id || r.bEventId === selectedEvent.value.id)
    .sort((a, b) => a.distanceMin - b.distanceMin),
)

function counterpart(row: PairRowView): { id: string; raw: string; utc: number; isA: boolean } {
  const selfIsA = row.aEventId === selectedEvent.value.id
  const id = selfIsA ? row.bEventId : row.aEventId
  const utc = selfIsA ? row.bUtcMs : row.aUtcMs
  const ev = eventsById.get(id)
  return { id, raw: ev?.raw ?? '(原始记录已不在样例中)', utc, isA: !selfIsA }
}

function submitCustomCorrection(): void {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(customValue.value.trim())
  if (!m) return
  const utcMs = Date.UTC(
    Number(m[1]), Number(m[2]) - 1, Number(m[3]),
    Number(m[4]), Number(m[5]), m[6] ? Number(m[6]) : 0,
  )
  correctEvent(selectedEvent.value.id, utcMs, customNote.value.trim() || '手动指定 UTC 时刻')
  customValue.value = ''
  customNote.value = ''
}

function applyPreset(utcMs: number, label: string): void {
  correctEvent(selectedEvent.value.id, utcMs, label)
}

function goPairingTable(): void {
  state.pairFilter = 'all'
  document.getElementById('pairing-card')?.scrollIntoView({ behavior: 'smooth', block: 'start' })
}

const statusMeta = computed(() => {
  const s = selectedResolution.value?.status
  if (s === 'ambiguous') return { text: '重复时间：同一钟面有两个真实候选', cls: 'badge-amber', icon: '⧖' }
  if (s === 'invalid') return { text: '无效时间：换钟跳过的一小时，等待人工补正', cls: 'badge-red', icon: '⚠' }
  return { text: '时刻已唯一确定，可直接核对配对', cls: 'badge-green', icon: '✓' }
})
</script>

<template>
  <section id="inspector-card" class="card" aria-label="核对工作台">
    <div class="card-head">
      <h2 class="card-title">
        <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <path d="M9 11l3 3L22 4" />
          <path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11" />
        </svg>
        核对工作台 · {{ selectedEvent.id }}
      </h2>
      <span class="badge" :class="statusMeta.cls">{{ statusMeta.icon }} {{ statusMeta.text }}</span>
    </div>

    <!-- 旧决定失效提示 -->
    <div v-if="staleReasons.length" class="inspector-section" style="padding-top: 0">
      <div class="banner banner-critical">
        <span class="banner-icon">⚠</span>
        <span>
          <b>这条记录的旧人工结论在当前时区设置下需要重新核对：</b>
          <span v-for="(r, i) in staleReasons" :key="i" style="display: block">· {{ r }}</span>
        </span>
      </div>
    </div>

    <!-- 重复时间：两个候选同时给出 -->
    <div v-if="selectedResolution?.status === 'ambiguous'" class="inspector-section">
      <div class="section-label">
        两个候选时刻（相差 1 小时）—— 请结合日志顺序、带偏移戳与对方站点记录选定
      </div>
      <div class="candidate-grid">
        <div
          v-for="(c, i) in selectedResolution.candidates"
          :key="c.key"
          class="candidate-card"
          :class="{ 'is-chosen': selectedDecision?.chosenCandidateKey === c.key }"
        >
          <div style="display:flex; align-items:center; gap:8px; flex-wrap: wrap">
            <span class="badge" :class="i === 0 ? 'badge-amber' : 'badge-blue'">候选 {{ i + 1 }}</span>
            <strong style="font-size: 12.5px">{{ c.label }}</strong>
          </div>
          <div class="candidate-time mono">{{ formatIsoUtc(c.utcMs) }}</div>
          <div class="candidate-clocks">
            <div class="candidate-clock">
              <div class="cc-label">甲站钟 · {{ state.settings.zoneA }}</div>
              <div class="cc-time">{{ formatTimeShort(c.utcMs, state.settings.zoneA) }} {{ zonedParts(c.utcMs, state.settings.zoneA).abbr }}</div>
            </div>
            <div class="candidate-clock">
              <div class="cc-label">乙站钟 · {{ state.settings.zoneB }}</div>
              <div class="cc-time">{{ formatTimeShort(c.utcMs, state.settings.zoneB) }} {{ zonedParts(c.utcMs, state.settings.zoneB).abbr }}</div>
            </div>
          </div>
          <div class="candidate-meta">
            <span>该候选容差内配对数：{{ pairRows.filter((r) => r.suggestion && (r.aKey === c.key || r.bKey === c.key)).length }} 条</span>
          </div>
          <button
            class="btn btn-sm"
            :class="selectedDecision?.chosenCandidateKey === c.key ? 'btn-good' : 'btn-primary'"
            @click="chooseCandidate(selectedEvent.id, c.key)"
          >
            {{ selectedDecision?.chosenCandidateKey === c.key ? '✓ 已选定此候选' : '选定为正确时刻' }}
          </button>
        </div>
      </div>
      <p class="card-desc" style="margin: 10px 0 0">
        选定只记录你的人工判断，不会隐藏另一个候选；在配对表中确认某条配对时，也会自动落定对应候选。
      </p>
    </div>

    <!-- 无效时间：明确等人补正 -->
    <div v-else-if="selectedResolution?.status === 'invalid'" class="inspector-section">
      <div class="section-label">跳时缺口补正（原始 02:30 从未在钟面出现，必须人工指定真实时刻）</div>

      <div v-if="selectedDecision?.type === 'correct'" class="banner banner-info" style="margin-bottom: 12px">
        <span class="banner-icon">✓</span>
        <span>
          已补正为 <b class="mono">{{ selectedDecision.correctionUtcMs != null ? formatIsoUtc(selectedDecision.correctionUtcMs) : '' }}</b>
          （{{ selectedDecision.correctionNote }}），补正时刻已参与配对。
        </span>
        <span class="spacer" />
        <button class="btn btn-sm btn-danger-ghost" @click="clearDecision(selectedEvent.id)">清除补正</button>
      </div>

      <div class="correction-form">
        <button
          v-for="p in CORRECTION_PRESETS"
          :key="p.id"
          class="preset-card"
          @click="applyPreset(p.utcMs, p.label)"
        >
          <span class="pc-label">
            <span class="badge badge-violet">建议补正</span>{{ p.label }}
          </span>
          <span class="pc-utc">{{ formatIsoUtc(p.utcMs) }}</span>
          <span class="pc-hint">{{ p.hint }}</span>
        </button>

        <div class="field-row">
          <label class="field">
            手动指定补正时刻（UTC）
            <input v-model="customValue" type="datetime-local" step="1" placeholder="2024-03-10T07:30:00" />
          </label>
          <label class="field" style="flex: 1; min-width: 180px">
            补正说明
            <input v-model="customNote" type="text" placeholder="例如：记录员事后按跳后钟面更正" />
          </label>
          <button class="btn btn-primary" :disabled="!customValue" @click="submitCustomCorrection">提交补正</button>
        </div>
      </div>
    </div>

    <!-- 正常事件：解析结论 -->
    <div v-else class="inspector-section">
      <div class="rule-box">
        <span class="rule-title">解析结论</span>
        <span>{{ selectedResolution?.summary }}</span>
        <span v-for="c in selectedResolution?.candidates ?? []" :key="c.key" class="rule-line">
          · {{ c.label }} → {{ formatIsoUtc(c.utcMs) }}｜站点钟面 {{ formatWall(c.wall) }}
        </span>
      </div>
    </div>

    <!-- 相关配对 -->
    <div class="inspector-section">
      <div class="section-label">
        与本条记录相关的配对（{{ relatedRows.length }}）
        <button v-if="relatedRows.length" class="btn btn-sm btn-ghost" @click="goPairingTable">在配对表中核对 →</button>
      </div>
      <div v-if="relatedRows.length === 0" class="empty-state" style="padding: 16px">
        当前容差内没有与这条记录相隔足够近的对端事件；可在顶栏调大容差或检查时区设置。
      </div>
      <div v-else style="display: flex; flex-direction: column; gap: 8px">
        <div
          v-for="r in relatedRows"
          :key="r.pairId"
          class="pair-side"
          style="border: 1px solid var(--line); border-radius: 10px; padding: 9px 11px"
          :style="r.stale ? { borderColor: '#eebbbb', background: 'var(--critical-soft)' } : undefined"
        >
          <div style="display:flex; align-items:center; gap:10px; flex-wrap: wrap">
            <button class="ps-id" @click="selectEvent(counterpart(r).id)">
              <span class="dot" :style="{ background: eventsById.get(counterpart(r).id)?.siteId === 'A' ? SITES.A.accent : SITES.B.accent }" />
              对端 {{ counterpart(r).id }} →
            </button>
            <span class="ps-raw mono" style="flex:1; min-width: 180px">{{ counterpart(r).raw }}</span>
            <span class="distance-pill" :class="r.distanceMin <= 2 ? 'tight' : r.distanceMin > 8 ? 'wide' : ''">
              相隔 {{ r.distanceMin }} 分钟
            </span>
            <span v-if="r.multi" class="badge badge-amber">一对多</span>
            <span v-if="r.status === 'confirmed'" class="badge badge-green">已确认</span>
            <span v-else-if="r.status === 'rejected'" class="badge badge-gray">已拒绝</span>
            <span v-if="r.stale" class="badge badge-red">旧确认失效</span>
            <button
              v-if="r.suggestion && r.status !== 'confirmed'"
              class="btn btn-sm btn-primary"
              @click="confirmPair(r.pairId)"
            >确认配对</button>
          </div>
          <div v-if="r.stale" class="stale-reasons">
            <span v-for="reason in r.staleReasons" :key="reason">· {{ reason }}</span>
          </div>
        </div>
      </div>
    </div>
  </section>
</template>
