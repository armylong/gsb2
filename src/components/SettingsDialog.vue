<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted } from 'vue'
import { SEGMENTS, SITES } from '../data/sample'
import { resetAll, setTolerance, setZone, state } from '../store'
import { COMMON_ZONES, formatWall, getDayClockMap } from '../lib/time'

interface RuleLine {
  segmentTitle: string
  zone: string
  kind: 'gap' | 'overlap'
  text: string
}

const ruleLines = computed<RuleLine[]>(() => {
  const lines: RuleLine[] = []
  for (const seg of SEGMENTS) {
    for (const td of seg.transitionDates) {
      const map = getDayClockMap(td.zone, td.year, td.month, td.day)
      for (const s of map.overlaps) {
        lines.push({
          segmentTitle: seg.title,
          zone: td.zone,
          kind: 'overlap',
          text: `重复 ${formatWall(s.wallStart, false)} – ${formatWall(s.wallEnd, false)}：同一钟点有两个真实落点`,
        })
      }
      for (const s of map.gaps) {
        lines.push({
          segmentTitle: seg.title,
          zone: td.zone,
          kind: 'gap',
          text: `缺口 ${formatWall(s.wallStart, false)} – ${formatWall(s.wallEnd, false)}：该小时钟面从未出现`,
        })
      }
    }
  }
  return lines
})

function close(): void {
  state.settingsOpen = false
}

function onKey(e: KeyboardEvent): void {
  if (e.key === 'Escape') close()
}

onMounted(() => window.addEventListener('keydown', onKey))
onBeforeUnmount(() => window.removeEventListener('keydown', onKey))

function onReset(): void {
  resetAll()
  close()
}
</script>

<template>
  <div class="modal-backdrop" @click.self="close">
    <div class="modal" role="dialog" aria-modal="true" aria-label="时区与配对设置">
      <div class="modal-head">
        <h2 style="font-size: 16px">时区解释与配对设置</h2>
        <button class="modal-close" aria-label="关闭" @click="close">✕</button>
      </div>

      <div class="modal-body">
        <div class="rule-box">
          <span class="rule-title">时区设置如何影响核对</span>
          <span>
            这里修改的是<b>「只有日期和钟面时间、不带时区」</b>的原始记录按哪个时区解释；
            自带 <code>Z</code> 或偏移戳的记录不受影响。修改后候选时刻会重算，
            此前的人工选定与配对确认会被标记为<b>「待重新核对」</b>，不会悄悄沿用。
          </span>
        </div>

        <div class="zone-row">
          <label>甲站钟面时区<br /><span class="card-desc">{{ SITES.A.stationName }}</span></label>
          <select :value="state.settings.zoneA" @change="setZone('A', ($event.target as HTMLSelectElement).value)">
            <option v-for="z in COMMON_ZONES" :key="z.value" :value="z.value">{{ z.label }}</option>
          </select>
        </div>

        <div class="zone-row">
          <label>乙站钟面时区<br /><span class="card-desc">{{ SITES.B.stationName }}</span></label>
          <select :value="state.settings.zoneB" @change="setZone('B', ($event.target as HTMLSelectElement).value)">
            <option v-for="z in COMMON_ZONES" :key="z.value" :value="z.label">{{ z.label }}</option>
          </select>
        </div>

        <div class="zone-row" style="grid-template-columns: 130px 1fr">
          <label>配对容差<br /><span class="card-desc">按实际时刻差</span></label>
          <div>
            <div style="display:flex; align-items:center; gap:12px">
              <input
                type="range" min="2" max="60" step="1"
                :value="state.settings.toleranceMin"
                @input="setTolerance(Number(($event.target as HTMLInputElement).value))"
              />
              <span class="distance-pill" style="min-width: 64px; text-align:center">±{{ state.settings.toleranceMin }} 分钟</span>
            </div>
            <div class="card-desc" style="margin-top: 6px">
              容差收窄后，超出窗口的旧确认会进入「失效待复核」；调大后会出现更多候选配对（包括一对多）。
            </div>
          </div>
        </div>

        <div class="rule-box">
          <span class="rule-title">引擎在固定样例日期上实测到的换钟结构</span>
          <span v-for="(l, i) in ruleLines" :key="i" class="rule-line"
            :style="{ color: l.kind === 'gap' ? 'var(--critical-ink)' : 'var(--warn-ink)' }">
            [{{ l.segmentTitle }} · {{ l.zone }}] {{ l.text }}
          </span>
        </div>

        <div style="display:flex; gap:10px; justify-content: space-between; flex-wrap: wrap">
          <button class="btn btn-danger-ghost" @click="onReset">恢复内置样例与全部初始确认</button>
          <button class="btn btn-primary" @click="close">完成</button>
        </div>
      </div>
    </div>
  </div>
</template>
