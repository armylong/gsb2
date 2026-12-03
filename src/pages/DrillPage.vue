<script setup lang="ts">
import { computed } from 'vue'
import { DRILL_CLIPS, DRILL_IDS, DRILL_LABEL } from '../audio/library'
import { audition } from '../audio/manager'
import ActiveClipBar from '../components/ActiveClipBar.vue'
import AuditionButton from '../components/AuditionButton.vue'

const queue = computed(() => audition.state.queue)
const isDrillQueue = computed(() => queue.value && queue.value.ids.length === DRILL_IDS.length &&
  queue.value.ids.every((id, i) => id === DRILL_IDS[i]))

const drillStarted = computed(() => isDrillQueue.value || DRILL_CLIPS.some((c) => audition.runtime(c.id).attempts > 0))
const allDone = computed(() => DRILL_CLIPS.every((c) => audition.runtime(c.id).status === 'ended'))
const secondFailed = computed(() => audition.runtime('drill-2').status === 'error')

function startDrill(): void {
  void audition.playQueue(DRILL_IDS, DRILL_LABEL)
}

function resetDrill(): void {
  audition.resetClips(DRILL_IDS)
}

function stageStatusText(id: string): string {
  const rt = audition.runtime(id)
  switch (rt.status) {
    case 'loading':
      return '正在准备…'
    case 'playing':
      return '正在播放'
    case 'paused':
      return '已暂停'
    case 'error':
      return '读取失败（队列已跳过）'
    case 'ended':
      return '已听完'
    case 'ready':
      return '已就绪'
    default:
      return '待播放'
  }
}

function stageState(id: string): string {
  return audition.runtime(id).status
}

function progressPct(id: string): number {
  const rt = audition.runtime(id)
  return rt.duration > 0 ? Math.round((rt.position / rt.duration) * 100) : 0
}

/** 日志只显示演练相关 + 队列 / 错误事件 */
const drillLogs = computed(() =>
  audition.state.logs.filter((l) => l.message.includes('演练') || l.message.includes('队列') || l.kind === 'error').slice(-14)
)

function formatTime(at: number): string {
  const d = new Date(at)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`
}
</script>

<template>
  <div class="page drill-page">
    <header class="page-head">
      <p class="eyebrow">Local Drill · 本地演练</p>
      <h1>三段顺序听力演练（含一次读不出）</h1>
      <p class="page-sub">
        这个演练完全在本地运行：三段声音都是 Web Audio 实时合成的小样音，
        不需要麦克风或外部音频文件。开始后按第 1 → 2 → 3 段顺序播放；
        假时间表会让<b>第 2 段第一次读取失败</b>，演练队列会记录失败并自动继续第 3 段——
        你也可以在第 2 段卡片上单独重试（第二次即可成功）。
      </p>
    </header>

    <section class="drill-control card">
      <div class="drill-control__buttons">
        <button type="button" class="btn btn--primary btn--lg" @click="startDrill">
          <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
            <path d="M8 5.5v13a1 1 0 0 0 1.54.84l10-6.5a1 1 0 0 0 0-1.68l-10-6.5A1 1 0 0 0 8 5.5Z" fill="currentColor" />
          </svg>
          {{ drillStarted ? '重新开始演练' : '开始演练（按顺序听三段）' }}
        </button>
        <button type="button" class="btn btn--ghost" @click="resetDrill">重置演练</button>
      </div>
      <p class="drill-control__hint" role="status">
        <template v-if="isDrillQueue && queue?.active">
          演练进行中：当前第 {{ (queue?.index ?? 0) + 1 }} / 3 段。可随时用卡片按钮或底部播放条暂停、切换。
        </template>
        <template v-else-if="isDrillQueue && queue?.finished">
          演练队列已走完（第 2 段失败也不影响第 3 段）。{{ allDone ? '三段均已处理完成。' : '' }}
        </template>
        <template v-else-if="secondFailed">
          第 2 段读取失败：队列应已自动跳到第 3 段；点第 2 段的按钮可重试。
        </template>
        <template v-else-if="allDone">
          三段都已处理完成（第 2 段重试成功也会走到这里）。可点「重新开始演练」再看一次失败跳过流程。
        </template>
        <template v-else>点击「开始演练」体验完整流程。</template>
      </p>
    </section>

    <ActiveClipBar source="drill" />

    <ol class="drill-stages">
      <li v-for="(clip, i) in DRILL_CLIPS" :key="clip.id" class="drill-stage card"
          :class="{
            'is-current': isDrillQueue && queue?.index === i && queue.active,
            'is-error': stageState(clip.id) === 'error',
            'is-done': stageState(clip.id) === 'ended'
          }">
        <div class="drill-stage__head">
          <span class="drill-stage__no" aria-hidden="true">{{ i + 1 }}</span>
          <div>
            <h2 class="drill-stage__title">{{ clip.title }}</h2>
            <p class="drill-stage__text">{{ clip.text }}</p>
          </div>
        </div>

        <div class="drill-stage__progress" aria-hidden="true">
          <span :style="{ width: `${progressPct(clip.id)}%` }" :data-status="stageState(clip.id)"></span>
        </div>

        <div class="drill-stage__foot">
          <span class="stage-status" :data-status="stageState(clip.id)">
            <span class="status-dot" aria-hidden="true"></span>{{ stageStatusText(clip.id) }}
          </span>
          <AuditionButton :id="clip.id" size="md" />
        </div>

        <p v-if="stageState(clip.id) === 'error'" class="drill-stage__error" role="alert">
          {{ audition.runtime(clip.id).error }}
        </p>
        <p v-else class="drill-stage__note">{{ clip.note }}</p>
      </li>
    </ol>

    <section class="card log-panel" aria-label="演练事件日志">
      <h2>事件时间线</h2>
      <ul class="log-list">
        <li v-for="log in drillLogs" :key="log.id" :class="`log-item log-item--${log.kind}`">
          <time>{{ formatTime(log.at) }}</time>
          <span>{{ log.message }}</span>
        </li>
        <li v-if="drillLogs.length === 0" class="log-empty">
          暂无事件 —— 点击「开始演练」后，加载、失败跳过、播放与结束都会记录在这里。
        </li>
      </ul>
    </section>
  </div>
</template>
