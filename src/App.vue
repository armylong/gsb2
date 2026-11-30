<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import RehearseView from './views/RehearseView.vue'
import EditorView from './views/EditorView.vue'
import ReportView from './views/ReportView.vue'
import RevisionDialog from './components/RevisionDialog.vue'
import {
  acceptRevision,
  clock,
  confirmCurrent,
  dismissPending,
  draftPending,
  endRehearsal,
  ignoredClockMs,
  isDraftDirty,
  pauseRehearsal,
  pendingRevision,
  releasedRevision,
  resumeRehearsal,
  rewindCurrent,
  setClockMode,
  setView,
  skipCurrent,
  startRehearsal,
  status,
  togglePause,
  totalElapsedMs,
  ui,
  jumpNextSpeaker,
} from './domain/store'
import { fmt } from './domain/engine'

const revisionDialogOpen = ref(false)
const revisionResult = ref<{ canContinue: boolean; summary: string } | null>(null)
const resumeAfterDialog = ref(false)

const tab = computed({
  get: () => ui.view,
  set: (v: 'rehearse' | 'edit' | 'report') => setView(v),
})

const showReportDot = computed(() => ui.hasReport)

function openRevisionReview(): void {
  if (!pendingRevision.value) return
  // Freeze the clock while the confirmation dialog is up; a modal review is
  // not rehearsal time.
  resumeAfterDialog.value = status.value === 'running'
  if (resumeAfterDialog.value) pauseRehearsal()
  revisionDialogOpen.value = true
}

function onAcceptRevision(): void {
  const result = acceptRevision()
  revisionDialogOpen.value = false
  revisionResult.value = { canContinue: result.canContinue, summary: result.summary }
  ui.view = 'rehearse'
  if (resumeAfterDialog.value) {
    resumeAfterDialog.value = false
    resumeRehearsal()
  }
}

function onRejectRevision(): void {
  dismissPending()
  revisionDialogOpen.value = false
  if (resumeAfterDialog.value) {
    resumeAfterDialog.value = false
    resumeRehearsal()
  }
}

function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  const tag = target.tagName
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable
}

function onKeydown(event: KeyboardEvent): void {
  if (revisionDialogOpen.value) {
    if (event.key === 'Escape') {
      event.preventDefault()
      onRejectRevision()
    }
    return
  }
  if (isTypingTarget(event.target)) return
  if (ui.view !== 'rehearse') return
  const target = event.target as HTMLElement | null
  if (target?.closest('[data-keyboard-guard]')) return

  const key = event.key.toLowerCase()
  switch (key) {
    case ' ':
      event.preventDefault()
      if (status.value === 'idle') startRehearsal()
      else togglePause()
      break
    case 'arrowright':
    case 'enter':
      event.preventDefault()
      if (status.value === 'idle') startRehearsal()
      else confirmCurrent()
      break
    case 'arrowleft':
      event.preventDefault()
      if (status.value !== 'idle') rewindCurrent()
      break
    case 's':
      event.preventDefault()
      if (status.value !== 'idle') skipCurrent()
      break
    case 'n':
      event.preventDefault()
      if (status.value !== 'idle') jumpNextSpeaker()
      break
    case 'end':
      event.preventDefault()
      if (status.value === 'running' || status.value === 'paused') endRehearsal()
      break
  }
}

onMounted(() => window.addEventListener('keydown', onKeydown))
onBeforeUnmount(() => window.removeEventListener('keydown', onKeydown))
</script>

<template>
  <div class="app">
    <header class="topbar">
      <div class="brand">
        <span class="mark">PROMPT</span>
        <span>提词台</span>
        <span class="sub">公开讲座 · 讲稿排练</span>
      </div>

      <nav class="tabs" aria-label="视图">
        <button class="tab" :class="{ active: ui.view === 'rehearse' }" @click="tab = 'rehearse'">
          排练
        </button>
        <button class="tab" :class="{ active: ui.view === 'edit' }" @click="tab = 'edit'">
          改稿
          <span v-if="isDraftDirty" class="dot" title="有尚未同步到排练的改动" />
        </button>
        <button class="tab" :class="{ active: ui.view === 'report' }" @click="tab = 'report'">
          报告
          <span v-if="showReportDot" class="dot" />
        </button>
      </nav>

      <div class="spacer" />

      <div class="rev-chip" :class="{ dirty: isDraftDirty }">
        排练版本 <b>v{{ releasedRevision ?? '—' }}</b>
        <template v-if="draftPending">
          · 待审 v{{ draftPending.revision }}
        </template>
        <template v-else-if="isDraftDirty"> · 稿面有改动</template>
      </div>

      <span v-if="ui.view === 'rehearse'" class="rev-chip">
        累计 <b>{{ fmt(totalElapsedMs) }}</b>
        <template v-if="ignoredClockMs > 0">
          · 忽略 {{ fmt(ignoredClockMs) }}
        </template>
      </span>

      <button
        v-if="pendingRevision"
        class="btn small primary"
        @click="openRevisionReview"
      >
        接收改稿 v{{ pendingRevision.revision }}
      </button>

      <div class="clock-menu" data-keyboard-guard>
        <button
          class="btn small ghost"
          :title="clock.mode === 'steady' ? '后台跳变按单帧上限裁切' : '后台跳变整段计入'"
          @click="setClockMode(clock.mode === 'steady' ? 'wall' : 'steady')"
        >
          时钟：{{ clock.mode === 'steady' ? '排练时钟' : '墙钟' }}
        </button>
      </div>
    </header>

    <main class="main">
      <RehearseView v-if="ui.view === 'rehearse'" />
      <EditorView v-else-if="ui.view === 'edit'" />
      <ReportView v-else />
    </main>

    <div v-if="ui.notice" class="notice" :class="ui.noticeTone">
      {{ ui.notice }}
    </div>

    <RevisionDialog
      v-if="revisionDialogOpen && pendingRevision"
      :next="pendingRevision"
      @accept="onAcceptRevision"
      @reject="onRejectRevision"
    />

    <div v-if="revisionResult" class="overlay" @click.self="revisionResult = null">
      <div class="dialog" style="width: min(520px, 100%)">
        <div class="dialog-head">
          <h2>改稿已接收</h2>
          <p>{{ revisionResult.summary }}</p>
        </div>
        <div class="dialog-body">
          <div class="verdict" :class="revisionResult.canContinue ? 'ok' : 'block'">
            <div class="icon">{{ revisionResult.canContinue ? '✓' : '!' }}</div>
            <div>
              <h4>{{ revisionResult.canContinue ? '可接着当前段' : '当前段需重新起步' }}</h4>
              <p>
                {{
                  revisionResult.canContinue
                    ? '当前段落的正文未变，排练停在原段，累计时间保留，剩余时间按新时长重算。'
                    : '当前段落的正文/提示条被改动，排练停在改后版本的本段，建议重新起读，累计时间保留。'
                }}
              </p>
            </div>
          </div>
        </div>
        <div class="dialog-foot">
          <button class="btn primary" @click="revisionResult = null">继续排练</button>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.clock-menu {
  display: flex;
}
</style>
