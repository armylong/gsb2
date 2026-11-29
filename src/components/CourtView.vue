<script setup lang="ts">
import { computed } from 'vue'
import { receiverOf, serverOf } from '../engine/engine'
import type { CourtSide, Frame, MatchConfig, PlayerRole, TeamId } from '../engine/types'

const props = defineProps<{
  frame: Frame | null
  config: MatchConfig
  selectedId: string | null
}>()

const emit = defineEmits<{ select: [playerId: string] }>()

interface Chip {
  playerId: string
  name: string
  team: TeamId
  court: CourtSide
  x: number
  y: number
  role: 'server' | 'receiver' | null
}

const W = 300
const H = 640
const NET_Y = H / 2

const server = computed<PlayerRole | null>(() => (props.frame && !props.frame.gameOver ? serverOf(props.frame) : null))
const receiver = computed<PlayerRole | null>(() => (props.frame && !props.frame.gameOver ? receiverOf(props.frame) : null))

const chips = computed<Chip[]>(() => {
  if (!props.frame) return []
  // 甲队默认在近端（画面下方）；换场只翻转方向
  const bottomTeam: TeamId = props.frame.endsFlipped ? 'B' : 'A'
  const topTeam: TeamId = bottomTeam === 'A' ? 'B' : 'A'
  const out: Chip[] = []
  const place = (team: TeamId, court: CourtSide) => {
    const playerId = props.frame!.courts[team][court]
    const player = props.config.players[team].find((p) => p.id === playerId)!
    // 近端队面对球网（朝上），其左区在画面左；远端队面朝下，其左区在画面右
    const leftX = team === bottomTeam ? W * 0.28 : W * 0.72
    const rightX = team === bottomTeam ? W * 0.72 : W * 0.28
    const x = court === 'left' ? leftX : rightX
    const y = team === bottomTeam ? H * 0.72 : H * 0.28
    const role =
      server.value?.playerId === playerId ? 'server' : receiver.value?.playerId === playerId ? 'receiver' : null
    out.push({ playerId, name: player.name, team, court, x, y, role })
  }
  ;(['left', 'right'] as CourtSide[]).forEach((c) => {
    place(topTeam, c)
    place(bottomTeam, c)
  })
  return out
})

const teamAt = (team: TeamId) => props.config.teamNames[team]
const bottomTeamName = computed(() => (props.frame ? teamAt(props.frame.endsFlipped ? 'B' : 'A') : ''))
const topTeamName = computed(() => (props.frame ? teamAt(props.frame.endsFlipped ? 'A' : 'B') : ''))
</script>

<template>
  <div class="court-wrap">
    <svg :viewBox="`0 0 ${W} ${H}`" class="court">
      <!-- 场地 -->
      <rect x="20" y="30" :width="W - 40" :height="H - 60" fill="#2e7d4f" stroke="#fff" stroke-width="3" />
      <!-- 中线（左右发球区分隔） -->
      <line :x1="W / 2" y1="30" :x2="W / 2" :y2="NET_Y" stroke="#fff" stroke-width="2" stroke-dasharray="6 4" />
      <line :x1="W / 2" y1="NET_Y" :x2="W / 2" :y2="H - 30" stroke="#fff" stroke-width="2" stroke-dasharray="6 4" />
      <!-- 球网 -->
      <line x1="10" :y1="NET_Y" :x2="W - 10" :y2="NET_Y" stroke="#ddd" stroke-width="5" />
      <!-- 队名 -->
      <text :x="W / 2" y="20" text-anchor="middle" class="team-label">{{ topTeamName }}（远）</text>
      <text :x="W / 2" :y="H - 6" text-anchor="middle" class="team-label">{{ bottomTeamName }}（近）</text>
      <text v-if="frame?.endsFlipped" :x="W - 14" y="20" text-anchor="end" class="flip-label">已换场</text>

      <!-- 球员 -->
      <g
        v-for="c in chips"
        :key="c.playerId"
        class="chip"
        :class="{ selected: c.playerId === selectedId }"
        @click="emit('select', c.playerId)"
      >
        <circle
          :cx="c.x"
          :cy="c.y"
          r="26"
          :fill="c.team === 'A' ? '#1f6feb' : '#c2452d'"
          :stroke="c.role === 'server' ? '#ffd23f' : c.role === 'receiver' ? '#7ef0c1' : 'rgba(255,255,255,.5)'"
          :stroke-width="c.role ? 5 : 2"
        />
        <text :x="c.x" :y="c.y + 5" text-anchor="middle" class="chip-name">{{ c.name }}</text>
        <text :x="c.x" :y="c.y + 42" text-anchor="middle" class="chip-court">
          {{ c.court === 'left' ? '左区' : '右区' }}
        </text>
        <g v-if="c.role">
          <rect :x="c.x + 14" :y="c.y - 40" width="26" height="20" rx="4" :fill="c.role === 'server' ? '#ffd23f' : '#7ef0c1'" />
          <text :x="c.x + 27" :y="c.y - 26" text-anchor="middle" class="badge">{{ c.role === 'server' ? '发' : '接' }}</text>
        </g>
      </g>
    </svg>
    <p class="hint">左右区均为该队面对球网视角；点击球员可查看身份。</p>
  </div>
</template>

<style scoped>
.court-wrap {
  max-width: 340px;
}
.court {
  width: 100%;
  background: #1d5c3a;
  border-radius: 8px;
}
.team-label {
  fill: #fff;
  font-size: 13px;
}
.flip-label {
  fill: #ffd23f;
  font-size: 12px;
}
.chip {
  cursor: pointer;
}
.chip.selected circle {
  stroke: #fff;
  stroke-dasharray: 4 3;
}
.chip-name {
  fill: #fff;
  font-size: 13px;
  pointer-events: none;
}
.chip-court {
  fill: rgba(255, 255, 255, 0.75);
  font-size: 11px;
  pointer-events: none;
}
.badge {
  font-size: 12px;
  font-weight: 700;
  fill: #222;
  pointer-events: none;
}
.hint {
  color: #888;
  font-size: 12px;
  margin-top: 6px;
}
</style>
