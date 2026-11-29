<script setup lang="ts">
import type { MatchConfig, MatchEvent, TimelineEntry } from '../engine/types'

defineProps<{
  entries: TimelineEntry[]
  pending: MatchEvent[]
  config: MatchConfig
  viewIndex: number | null
}>()

const emit = defineEmits<{
  view: [entryCount: number]
  correct: [entry: TimelineEntry]
  discardPending: [eventId: string]
}>()

const name = (config: MatchConfig, id: string) =>
  [...config.players.A, ...config.players.B].find((p) => p.id === id)?.name ?? id
</script>

<template>
  <div class="history">
    <h3>回合记录</h3>
    <ol class="list">
      <li
        v-for="(e, i) in entries"
        :key="e.event.id"
        :class="{ boundary: e.event.kind === 'game-start', viewing: viewIndex === i + 1 }"
      >
        <template v-if="e.event.kind === 'game-start'">
          <span class="tag">第 {{ e.stateAfter.gameIndex + 1 }} 局开始</span>
          <span>
            {{ config.teamNames[e.event.setup.servingTeam] }} 先发
            <template v-if="e.stateAfter.gameIndex > 0">（局间换场）</template>
          </span>
          <button class="mini" @click="emit('view', i + 1)">回看</button>
        </template>
        <template v-else>
          <span class="no">#{{ i + 1 }}</span>
          <span class="tag">局{{ e.stateAfter.gameIndex + 1 }}</span>
          <span v-if="e.server && e.stateBefore">
            {{ config.teamNames[e.server.team] }}·{{ name(config, e.server.playerId) }}发 →
            {{ name(config, e.receiver!.playerId) }}接
            （{{ e.stateBefore.score.A }}-{{ e.stateBefore.score.B }}）
          </span>
          <strong :class="e.event.winner === 'A' ? 'win-a' : 'win-b'">
            {{ config.teamNames[e.event.winner] }}得分
          </strong>
          <span v-if="e.swapped" class="flag">换位</span>
          <span v-if="e.flipped" class="flag flip">换场</span>
          <span v-if="e.gameEnded" class="flag end">局终</span>
          <span v-if="e.matchEnded" class="flag end">场终</span>
          <em v-if="e.event.note" class="note">{{ e.event.note }}</em>
          <button class="mini" @click="emit('view', i + 1)">回看</button>
          <button class="mini warn" @click="emit('correct', e)">更正</button>
        </template>
      </li>
    </ol>

    <div v-if="pending.length" class="pending">
      <h4>待人工重放（局已结束，放不进原局）</h4>
      <div v-for="p in pending" :key="p.id" class="pending-row">
        <span v-if="p.kind === 'rally'">{{ config.teamNames[p.winner] }}得分 {{ p.note }}</span>
        <span v-else>开局记录</span>
        <button class="mini" @click="emit('discardPending', p.id)">移除</button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.list {
  list-style: none;
  margin: 0;
  padding: 0;
  max-height: 380px;
  overflow: auto;
  font-size: 13px;
}
li {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  padding: 5px 6px;
  border-bottom: 1px solid #262626;
}
li.boundary {
  background: #1c2430;
}
li.viewing {
  outline: 1px solid #4d9fff;
}
.no {
  color: #777;
}
.tag {
  background: #2a2a2a;
  border-radius: 3px;
  padding: 1px 5px;
  font-size: 12px;
}
.flag {
  background: #3a3a1a;
  color: #ffd23f;
  border-radius: 3px;
  padding: 1px 5px;
  font-size: 12px;
}
.flag.flip {
  background: #12382c;
  color: #7ef0c1;
}
.flag.end {
  background: #3d1f1f;
  color: #ff9d9d;
}
.win-a {
  color: #7fb0ff;
}
.win-b {
  color: #ff9d84;
}
.note {
  color: #999;
  font-size: 12px;
}
.mini {
  font-size: 12px;
  padding: 2px 8px;
}
.warn {
  border-color: #8a6d1a;
  color: #ffd23f;
}
.pending {
  margin-top: 10px;
  border: 1px dashed #8a6d1a;
  border-radius: 6px;
  padding: 8px 10px;
}
.pending h4 {
  margin: 0 0 6px;
  color: #ffd23f;
  font-size: 13px;
}
.pending-row {
  display: flex;
  justify-content: space-between;
  font-size: 13px;
  padding: 3px 0;
}
</style>
