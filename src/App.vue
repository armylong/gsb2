<script setup lang="ts">
import { computed, ref } from 'vue'
import CourtView from './components/CourtView.vue'
import SetupForm from './components/SetupForm.vue'
import HistoryPanel from './components/HistoryPanel.vue'
import ChecklistTable from './components/ChecklistTable.vue'
import CorrectionDialog from './components/CorrectionDialog.vue'
import NextGameDialog from './components/NextGameDialog.vue'
import {
  state,
  timeline,
  viewFrame,
  isLive,
  startMatch,
  recordRally,
  startNextGame,
  commitCorrection,
  undoCorrection,
  discardPending,
  loadDrill,
  resetAll,
} from './store'
import { receiverOf, serverOf } from './engine/engine'
import type { TimelineEntry } from './engine/types'

const selectedId = ref<string | null>(null)
const correcting = ref<TimelineEntry | null>(null)
const showNextGame = ref(false)
const tab = ref<'history' | 'checklist'>('history')

const config = computed(() => state.config!)
const finalFrame = computed(() => timeline.value.final)
const entries = computed(() => timeline.value.entries)

const roles = computed(() => {
  const f = viewFrame.value
  if (!f || f.gameOver) return { server: null, receiver: null }
  return { server: serverOf(f), receiver: receiverOf(f) }
})

const playerName = (id: string) =>
  [...config.value.players.A, ...config.value.players.B].find((p) => p.id === id)?.name ?? id

const selectedInfo = computed(() => {
  const f = viewFrame.value
  if (!f || !selectedId.value) return null
  for (const t of ['A', 'B'] as const) {
    for (const c of ['left', 'right'] as const) {
      if (f.courts[t][c] === selectedId.value) {
        const role =
          roles.value.server?.playerId === selectedId.value
            ? '当前发球人'
            : roles.value.receiver?.playerId === selectedId.value
              ? '当前接球人'
              : '无任务'
        return `${config.value.teamNames[t]}·${playerName(selectedId.value)}，站${c === 'left' ? '左' : '右'}区 —— ${role}`
      }
    }
  }
  return null
})

// —— 回看 ——
const cursor = computed({
  get: () => state.viewIndex ?? entries.value.length,
  set: (v: number) => {
    state.viewIndex = v >= entries.value.length ? null : v
  },
})
const step = (d: number) => {
  cursor.value = Math.min(entries.value.length, Math.max(0, cursor.value + d))
}

function confirmCorrection(eventId: string, patch: { winner: 'A' | 'B'; note: string }) {
  commitCorrection(eventId, patch)
  correcting.value = null
}
</script>

<template>
  <SetupForm v-if="!state.started" @start="startMatch" @load-drill="loadDrill" />

  <div v-else class="app">
    <header>
      <strong>双打发球站位练习</strong>
      <template v-if="finalFrame">
        <span class="score">
          局分 {{ finalFrame.gamesWon.A }} : {{ finalFrame.gamesWon.B }} ｜ 第 {{ finalFrame.gameIndex + 1 }} 局
          {{ finalFrame.score.A }} : {{ finalFrame.score.B }}
        </span>
        <span v-if="!finalFrame.gameOver" class="serve">
          {{ config.teamNames[finalFrame.servingTeam] }}发球
        </span>
        <span v-else-if="finalFrame.matchOver" class="serve end">
          比赛结束，{{ config.teamNames[finalFrame.matchWinner!] }}获胜
        </span>
        <span v-else class="serve end">第 {{ finalFrame.gameIndex + 1 }} 局结束</span>
      </template>
      <span class="spacer" />
      <button v-if="state.undoStack.length" class="mini warn" @click="undoCorrection">
        撤回上次更正（{{ state.undoStack.length }}）
      </button>
      <button class="mini" @click="resetAll">重新开始</button>
    </header>

    <main>
      <section class="left">
        <CourtView :frame="viewFrame" :config="config" :selected-id="selectedId" @select="selectedId = $event" />
        <p v-if="selectedInfo" class="sel-info">{{ selectedInfo }}</p>
        <p v-if="roles.server && roles.receiver" class="sel-info">
          当前：{{ playerName(roles.server.playerId) }} 发（{{ roles.server.court === 'left' ? '左' : '右' }}区） →
          {{ playerName(roles.receiver.playerId) }} 接
        </p>

        <div class="replay">
          <button class="mini" @click="step(-1)" :disabled="cursor <= 0">◀</button>
          <input type="range" min="0" :max="entries.length" v-model.number="cursor" />
          <button class="mini" @click="step(1)" :disabled="cursor >= entries.length">▶</button>
          <span class="pos">{{ cursor }} / {{ entries.length }}</span>
          <button v-if="!isLive" class="mini" @click="state.viewIndex = null">回到最新</button>
        </div>
      </section>

      <section class="right">
        <div class="controls" v-if="isLive && finalFrame && !finalFrame.gameOver">
          <input v-model="state.note" placeholder="本回合备注（可空）" @keyup.enter="recordRally(finalFrame.servingTeam)" />
          <div class="btns">
            <button class="primary" @click="recordRally('A')">{{ config.teamNames.A }} 得分</button>
            <button class="primary" @click="recordRally('B')">{{ config.teamNames.B }} 得分</button>
          </div>
        </div>
        <div v-else-if="isLive && finalFrame?.gameOver && !finalFrame.matchOver" class="controls">
          <button class="primary" @click="showNextGame = true">设置并开始下一局</button>
        </div>
        <p v-else-if="!isLive" class="dim">正在回看历史，记回合请先「回到最新」。</p>

        <div class="tabs">
          <button :class="{ on: tab === 'history' }" @click="tab = 'history'">历史 / 更正</button>
          <button :class="{ on: tab === 'checklist' }" @click="tab = 'checklist'">核对表</button>
        </div>

        <HistoryPanel
          v-if="tab === 'history'"
          :entries="entries"
          :pending="timeline.pending"
          :config="config"
          :view-index="state.viewIndex"
          @view="cursor = $event"
          @correct="correcting = $event"
          @discard-pending="discardPending"
        />
        <ChecklistTable v-else :timeline="timeline" :config="config" />
      </section>
    </main>

    <CorrectionDialog
      v-if="correcting"
      :entry="correcting"
      :config="config"
      @confirm="confirmCorrection"
      @cancel="correcting = null"
    />
    <NextGameDialog
      v-if="showNextGame && finalFrame"
      :config="config"
      :frame="finalFrame"
      @start="startNextGame($event); showNextGame = false"
      @cancel="showNextGame = false"
    />
  </div>
</template>

<style scoped>
.app {
  max-width: 1080px;
  margin: 0 auto;
}
header {
  display: flex;
  align-items: center;
  gap: 14px;
  padding: 8px 0;
  border-bottom: 1px solid #333;
}
.score {
  color: #ddd;
}
.serve {
  color: #ffd23f;
}
.serve.end {
  color: #7ef0c1;
}
.spacer {
  flex: 1;
}
main {
  display: flex;
  gap: 24px;
  margin-top: 14px;
  align-items: flex-start;
}
.left {
  flex: 0 0 340px;
}
.right {
  flex: 1;
  min-width: 0;
}
.sel-info {
  font-size: 13px;
  color: #7ef0c1;
  margin: 6px 0;
}
.replay {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 8px;
}
.replay input[type='range'] {
  flex: 1;
}
.pos {
  font-size: 12px;
  color: #999;
}
.controls input {
  width: 100%;
  box-sizing: border-box;
  background: #1b1b1b;
  color: #eee;
  border: 1px solid #444;
  border-radius: 4px;
  padding: 8px;
  margin-bottom: 8px;
}
.btns {
  display: flex;
  gap: 8px;
}
.btns button {
  flex: 1;
}
.tabs {
  display: flex;
  gap: 6px;
  margin: 14px 0 8px;
}
.tabs button.on {
  border-color: #4d9fff;
  color: #4d9fff;
}
.dim {
  color: #888;
  font-size: 13px;
}
.warn {
  border-color: #8a6d1a;
  color: #ffd23f;
}
.mini {
  font-size: 12px;
  padding: 2px 8px;
}
</style>
