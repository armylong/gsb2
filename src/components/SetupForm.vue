<script setup lang="ts">
import { reactive } from 'vue'
import { DRILLS } from '../engine/drills'
import type { Drill } from '../engine/drills'
import type { GameSetup, MatchConfig, TeamId } from '../engine/types'

const emit = defineEmits<{
  start: [config: MatchConfig, firstGame: GameSetup]
  loadDrill: [drill: Drill]
}>()

const teams = reactive({
  A: { name: '甲队', p1: '甲一', p2: '甲二', left: 'A2' },
  B: { name: '乙队', p1: '乙一', p2: '乙二', left: 'B2' },
})
const servingTeam = reactive<{ value: TeamId }>({ value: 'A' })
const score = reactive({ A: 0, B: 0 })

const clampScore = (v: number) => Math.min(6, Math.max(0, Math.floor(v) || 0))

function submit() {
  const config: MatchConfig = {
    teamNames: { A: teams.A.name || '甲队', B: teams.B.name || '乙队' },
    players: {
      A: [
        { id: 'A1', name: teams.A.p1 || '甲一' },
        { id: 'A2', name: teams.A.p2 || '甲二' },
      ],
      B: [
        { id: 'B1', name: teams.B.p1 || '乙一' },
        { id: 'B2', name: teams.B.p2 || '乙二' },
      ],
    },
  }
  const courtsOf = (t: TeamId) => {
    const left = teams[t].left
    const right = t === 'A' ? (left === 'A1' ? 'A2' : 'A1') : left === 'B1' ? 'B2' : 'B1'
    return { left, right }
  }
  const firstGame: GameSetup = {
    servingTeam: servingTeam.value,
    courts: { A: courtsOf('A'), B: courtsOf('B') },
    initialScore: { A: clampScore(score.A), B: clampScore(score.B) },
  }
  emit('start', config, firstGame)
}
</script>

<template>
  <div class="setup">
    <h1>双打发球站位练习</h1>
    <p class="sub">缩短赛制：三局两胜，每局先到 7 分，决胜局先到 4 分换场。</p>

    <section class="card">
      <h2>队伍与初始站位</h2>
      <div class="teams">
        <div v-for="t in (['A', 'B'] as TeamId[])" :key="t" class="team-box">
          <label>队名 <input v-model="teams[t].name" /></label>
          <label>队员 1 <input v-model="teams[t].p1" /></label>
          <label>队员 2 <input v-model="teams[t].p2" /></label>
          <label>
            左区（面对球网）
            <select v-model="teams[t].left">
              <option :value="t === 'A' ? 'A1' : 'B1'">{{ teams[t].p1 }}</option>
              <option :value="t === 'A' ? 'A2' : 'B2'">{{ teams[t].p2 }}</option>
            </select>
          </label>
        </div>
      </div>
    </section>

    <section class="card">
      <h2>开局</h2>
      <label>
        先发方
        <select v-model="servingTeam.value">
          <option value="A">{{ teams.A.name }}</option>
          <option value="B">{{ teams.B.name }}</option>
        </select>
      </label>
      <label>
        初始分 {{ teams.A.name }}
        <input type="number" min="0" max="6" v-model.number="score.A" />
      </label>
      <label>
        初始分 {{ teams.B.name }}
        <input type="number" min="0" max="6" v-model.number="score.B" />
      </label>
      <button class="primary" @click="submit">开始练习</button>
    </section>

    <section class="card">
      <h2>内置演习</h2>
      <div v-for="d in DRILLS" :key="d.id" class="drill">
        <div>
          <strong>{{ d.title }}</strong>
          <p>{{ d.description }}</p>
        </div>
        <button @click="emit('loadDrill', d)">载入</button>
      </div>
    </section>
  </div>
</template>

<style scoped>
.setup {
  max-width: 720px;
  margin: 0 auto;
}
.sub {
  color: #888;
}
.card {
  border: 1px solid #333;
  border-radius: 8px;
  padding: 12px 16px;
  margin: 12px 0;
}
.teams {
  display: flex;
  gap: 16px;
  flex-wrap: wrap;
}
.team-box {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
label {
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 13px;
  color: #bbb;
  margin-bottom: 8px;
}
input,
select {
  background: #1b1b1b;
  color: #eee;
  border: 1px solid #444;
  border-radius: 4px;
  padding: 6px 8px;
  font-size: 14px;
}
.drill {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
  padding: 8px 0;
  border-top: 1px solid #2a2a2a;
}
.drill p {
  margin: 4px 0 0;
  color: #999;
  font-size: 13px;
}
</style>
