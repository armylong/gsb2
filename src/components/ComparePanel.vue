<script setup lang="ts">
import { computed } from 'vue'
import { state, visibility } from '../store'
import type { Seat, Target } from '../types'

const groupSeats = computed(() => state.seats.filter((s) => state.compareSeatIds.includes(s.id)))

interface TargetSummary {
  target: Target
  visible: Seat[]
  blocked: { seat: Seat; blocker: string }[]
}

const summaries = computed<TargetSummary[]>(() => {
  void state.visVersion
  return state.targets.map((target) => {
    const visible: Seat[] = []
    const blocked: { seat: Seat; blocker: string }[] = []
    for (const seat of groupSeats.value) {
      const r = visibility(seat, target)
      if (r.blocked) blocked.push({ seat, blocker: r.blockerName ?? '?' })
      else visible.push(seat)
    }
    return { target, visible, blocked }
  })
})

function jump(seat: Seat, target: Target): void {
  state.selectedSeatId = seat.id
  state.selectedTargetId = target.id
}

function selectAll(): void {
  state.compareSeatIds = state.seats.map((s) => s.id)
}
function selectRow(row: number): void {
  const ids = new Set(state.compareSeatIds)
  for (const s of state.seats) if (s.row === row) ids.add(s.id)
  state.compareSeatIds = [...ids]
}
function clear(): void {
  state.compareSeatIds = []
}
</script>

<template>
  <div class="panel">
    <h2>座位组对比</h2>
    <div class="btns">
      <button :class="{ active: state.compareMode }" @click="state.compareMode = !state.compareMode">
        {{ state.compareMode ? '选座中(点座位增减)' : '开启选座' }}
      </button>
      <button @click="selectAll">全选</button>
      <button v-for="r in [...new Set(state.seats.map((s) => s.row))]" :key="r" @click="selectRow(r)">+{{ r }}排</button>
      <button @click="clear">清空</button>
      <span class="small">已选 {{ groupSeats.length }} 座</span>
    </div>
    <div v-if="!groupSeats.length" class="small">开启选座后在平面图上点座位加入对比组; 移动布景不会清空已选座位。</div>
    <div v-for="sm in summaries" :key="sm.target.id" class="target-block">
      <h3>
        {{ sm.target.name }}:
        <template v-if="sm.blocked.length === 0">全部 {{ sm.visible.length }} 座可见</template>
        <template v-else-if="sm.visible.length === 0">全部被挡</template>
        <template v-else>{{ sm.visible.length }}/{{ groupSeats.length }} 可见</template>
      </h3>
      <div v-if="sm.visible.length && sm.blocked.length" class="cols">
        <div>
          <div class="small">可见的位:</div>
          <span v-for="s in sm.visible" :key="s.id" class="tag ok" @click="jump(s, sm.target)">{{ s.label }}</span>
        </div>
        <div>
          <div class="small">被挡的位:</div>
          <span v-for="b in sm.blocked" :key="b.seat.id" class="tag bad" @click="jump(b.seat, sm.target)">
            {{ b.seat.label }}←{{ b.blocker }}
          </span>
        </div>
      </div>
      <div v-else-if="sm.blocked.length" class="cols">
        <div>
          <span v-for="b in sm.blocked" :key="b.seat.id" class="tag bad" @click="jump(b.seat, sm.target)">
            {{ b.seat.label }}←{{ b.blocker }}
          </span>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.btns { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; margin-bottom: 6px; }
.cols { display: flex; flex-direction: column; gap: 4px; }
.tag {
  display: inline-block;
  font-size: 11px;
  border-radius: 4px;
  padding: 1px 6px;
  margin: 1px 2px;
  cursor: pointer;
}
.tag.ok { background: #e2efe2; color: #2f6f4f; }
.tag.bad { background: #f6e3e0; color: #a03a2a; }
</style>
