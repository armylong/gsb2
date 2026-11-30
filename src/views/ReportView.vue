<script setup lang="ts">
import { computed } from 'vue'
import { fmt } from '../domain/engine'
import {
  buildReport,
  clock,
  endRehearsal,
  restartRehearsal,
  status,
  ui,
} from '../domain/store'

const report = computed(() => {
  void ui.frame
  return buildReport()
})

const rows = computed(() => report.value?.rows ?? [])
const skipAudit = computed(() => report.value?.skipAudit ?? [])
const rewindAudit = computed(() => report.value?.rewindAudit ?? [])
const clockJumps = computed(
  () => report.value?.events.filter((e) => e.type === 'clock-jump') ?? [],
)

const outcomeLabel: Record<string, string> = {
  auto: '自动推进',
  confirmed: '手动确认',
  skipped: '跳过',
  omitted: '计划跳过',
  jumped: '跳段到达',
  rewound: '回退到达',
  ended: '收尾',
  'not-visited': '未到达',
  'in-progress': '进行中',
}

function deltaClass(deltaMs: number): string {
  if (deltaMs > 2000) return 'delta pos'
  if (deltaMs < -2000) return 'delta neg'
  return 'delta zero'
}

function deltaLabel(deltaMs: number): string {
  if (Math.abs(deltaMs) < 1000) return '0s'
  const sign = deltaMs > 0 ? '+' : '−'
  return sign + fmt(Math.abs(deltaMs))
}

function exportReport(): void {
  if (!report.value) return
  const payload = JSON.stringify(report.value, null, 2)
  const blob = new Blob([payload], { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = `rehearsal-report-v${report.value.revision}.json`
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
</script>

<template>
  <div v-if="report" class="report scroll-thin">
    <div class="report-head">
      <div>
        <h1>排练报告</h1>
        <div class="meta" style="margin-top: 6px">
          {{ report.scriptTitle }} · 使用版本 v{{ report.revision }} ·
          {{ report.segmentCount }} 段 · {{ clock.mode === 'steady' ? '排练时钟' : '墙钟' }}
        </div>
      </div>
      <div class="spacer" />
      <button class="btn" @click="exportReport">导出 JSON</button>
      <button v-if="status === 'running' || status === 'paused'" class="btn danger" @click="endRehearsal">
        结束本轮
      </button>
      <button v-if="status === 'ended'" class="btn" @click="restartRehearsal">再排一轮</button>
      <button class="btn primary" @click="ui.view = 'rehearse'">回到排练</button>
    </div>

    <div class="kpi-row">
      <div class="kpi good">
        <div class="k">累计用时</div>
        <div class="v">{{ fmt(report.actualMs) }}</div>
      </div>
      <div class="kpi">
        <div class="k">全稿计划</div>
        <div class="v">{{ fmt(report.plannedMs) }}</div>
      </div>
      <div class="kpi" :class="report.actualMs > report.plannedMs ? 'warn' : ''">
        <div class="k">按计划还剩</div>
        <div class="v">{{ fmt(Math.max(0, report.plannedMs - report.actualMs)) }}</div>
      </div>
      <div class="kpi">
        <div class="k">走完段落</div>
        <div class="v">
          {{ report.completedCount }}<small>/ {{ report.visitedCount }} 到达</small>
        </div>
      </div>
      <div class="kpi" :class="report.skippedCount ? 'bad' : ''">
        <div class="k">跳过</div>
        <div class="v">{{ report.skippedCount }}</div>
      </div>
      <div class="kpi" :class="report.rewindCount ? 'warn' : ''">
        <div class="k">回退</div>
        <div class="v">{{ report.rewindCount }}</div>
      </div>
    </div>

    <div class="report-grid">
      <div class="panel">
        <div class="panel-head">
          <h3>分段核对</h3>
          <span style="font-size: 12px; color: var(--text-faint)">
            实到 vs 计划，正差为超时
          </span>
        </div>
        <table class="rows">
          <thead>
            <tr>
              <th>段落</th>
              <th>讲者</th>
              <th>计划</th>
              <th>实到</th>
              <th>差值</th>
              <th>到达</th>
              <th>结果</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="row in rows" :key="row.id" :class="{ 'in-progress': row.inProgress }">
              <td class="row-title">
                <span style="color: var(--text-faint); font-family: var(--mono); margin-right: 7px">{{ row.index + 1 }}</span>{{ row.title }}
              </td>
              <td style="text-align: left; color: var(--text-dim)">{{ row.speakerName }}</td>
              <td>{{ fmt(row.plannedMs) }}</td>
              <td>{{ fmt(row.actualMs) }}</td>
              <td :class="deltaClass(row.deltaMs)">{{ deltaLabel(row.deltaMs) }}</td>
              <td>{{ row.visits }}</td>
              <td>
                <span class="outcome-pill" :class="row.outcome">{{ outcomeLabel[row.outcome] ?? row.outcome }}</span>
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      <div class="side-stack">
        <div class="panel">
          <div class="panel-head">
            <h3>跳过 / 换讲者记录</h3>
            <span class="chip" :class="skipAudit.length ? 'manual' : ''">{{ skipAudit.length }}</span>
          </div>
          <div v-if="skipAudit.length" class="audit-list">
            <div v-for="(entry, i) in skipAudit" :key="i" class="audit-item">
              <span class="at">{{ fmt(entry.atMs) }}</span>
              <span class="audit-kind" :class="entry.reason">{{ entry.reason === 'skip' ? '跳过' : entry.reason === 'jump-speaker' ? '换讲者' : '跳段' }}</span>
              <span class="what">{{ entry.detail }}</span>
            </div>
          </div>
          <div v-else class="empty-note">本轮没有跳过。</div>
        </div>

        <div class="panel">
          <div class="panel-head">
            <h3>回退记录</h3>
            <span class="chip" :class="rewindAudit.length ? 'paused' : ''">{{ rewindAudit.length }}</span>
          </div>
          <div v-if="rewindAudit.length" class="audit-list">
            <div v-for="(entry, i) in rewindAudit" :key="i" class="audit-item">
              <span class="at">{{ fmt(entry.atMs) }}</span>
              <span class="audit-kind rewind">回退</span>
              <span class="what">
                <b>{{ entry.fromTitle }}</b> → <b>{{ entry.toTitle }}</b>
              </span>
            </div>
          </div>
          <div v-else class="empty-note">本轮没有回退。</div>
        </div>

        <div class="panel">
          <div class="panel-head">
            <h3>计时说明</h3>
            <span class="chip">{{ clock.mode === 'steady' ? '排练时钟' : '墙钟' }}</span>
          </div>
          <div class="clock-note">
            后台标签页/锁屏造成的墙钟跳变共
            <b>{{ clockJumps.length }}</b> 次，已忽略 <b>{{ fmt(report.ignoredClockMs) }}</b>，
            整段计入 <b>{{ fmt(report.countedJumpMs) }}</b>。
            <template v-if="clock.mode === 'steady'">
              当前为排练时钟：每次跳变只按一帧上限计入，其余记入“已忽略”，换回前台不会突然加时。
            </template>
            <template v-else>当前为墙钟：跳变整段计入排练用时。</template>
          </div>
          <div v-if="clockJumps.length" class="audit-list">
            <div v-for="event in clockJumps" :key="event.seq" class="audit-item">
              <span class="at">{{ fmt(event.atMs) }}</span>
              <span class="audit-kind jump-segment">跳变</span>
              <span class="what">{{ event.note }}</span>
            </div>
          </div>
        </div>

        <div class="panel">
          <div class="panel-head">
            <h3>操作轨迹</h3>
            <span class="chip">{{ report.events.length }}</span>
          </div>
          <div class="audit-list">
            <div
              v-for="event in report.events.filter((e) => e.type !== 'clock-jump').slice(-16)"
              :key="event.seq"
              class="audit-item"
            >
              <span class="at">{{ fmt(event.atMs) }}</span>
              <span class="what">
                {{
                  {
                    start: '开始',
                    pause: '暂停',
                    resume: '继续',
                    advance: '确认推进',
                    'auto-advance': '自动推进',
                    skip: '跳过',
                    rewind: '回退',
                    'jump-speaker': '换讲者',
                    'jump-segment': '跳段',
                    revision: '换稿',
                    end: '结束',
                    'clock-jump': '墙钟跳变',
                    restore: '恢复',
                  }[event.type] ?? event.type
                }}
                <template v-if="event.note"> · {{ event.note }}</template>
              </span>
            </div>
          </div>
        </div>
      </div>
    </div>

    <p style="margin-top: 22px; color: var(--text-faint); font-size: 12px">
      报告基于排练使用的 v{{ report.revision }} 生成；刷新页面后位置与累计时间会恢复，但报告以当前会话为准。
    </p>
  </div>
  <div v-else class="report">
    <div class="empty-note" style="padding: 60px">
      还没有排练记录。
      <button class="btn primary" style="margin-left: 12px" @click="ui.view = 'rehearse'">去排练</button>
    </div>
  </div>
</template>
