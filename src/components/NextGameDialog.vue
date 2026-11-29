<script setup lang="ts">
import { reactive } from 'vue'
import type { Frame, GameSetup, MatchConfig, TeamId } from '../engine/types'

const props = defineProps<{
  config: MatchConfig
  frame: Frame // 刚结束那一局的末态
}>()

const emit = defineEmits<{
  start: [setup: GameSetup]
  cancel: []
}>()

// 新一局：上一局赢家先发（固定），站位可选，默认沿用上局末站位
const left = reactive<Record<TeamId, string>>({
  A: props.frame.courts.A.left,
  B: props.frame.courts.B.left,
})

function submit() {
  const courtsOf = (t: TeamId) => {
    const ids = props.config.players[t].map((p) => p.id)
    const l = left[t]
    return { left: l, right: ids.find((id) => id !== l)! }
  }
  emit('start', {
    servingTeam: props.frame.gameWinner!, // 下一局由上一局赢家先发
    courts: { A: courtsOf('A'), B: courtsOf('B') },
    initialScore: { A: 0, B: 0 },
  })
}
</script>

<template>
  <div class="mask" @click.self="emit('cancel')">
    <div class="dialog">
      <h3>第 {{ frame.gameIndex + 2 }} 局开始设置</h3>
      <p class="info">
        上一局 {{ config.teamNames[frame.gameWinner!] }} 获胜，下一局由其先发；局间换场（只调场地方向）。
      </p>
      <div v-for="t in (['A', 'B'] as TeamId[])" :key="t" class="row">
        <span>{{ config.teamNames[t] }} 左区（面对球网）：</span>
        <select v-model="left[t]">
          <option v-for="p in config.players[t]" :key="p.id" :value="p.id">{{ p.name }}</option>
        </select>
      </div>
      <div class="actions">
        <button @click="emit('cancel')">取消</button>
        <button class="primary" @click="submit">开始第 {{ frame.gameIndex + 2 }} 局</button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.mask {
  position: fixed;
  inset: 0;
  background: rgba(0, 0, 0, 0.6);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 10;
}
.dialog {
  background: #1e1e1e;
  border: 1px solid #444;
  border-radius: 8px;
  padding: 16px 20px;
  width: 420px;
}
.info {
  color: #999;
  font-size: 13px;
}
.row {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 10px 0;
  font-size: 14px;
}
select {
  background: #141414;
  color: #eee;
  border: 1px solid #444;
  border-radius: 4px;
  padding: 6px 8px;
}
.actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  margin-top: 12px;
}
</style>
