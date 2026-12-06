<script setup lang="ts">
import { removeScenery, state, updateSceneryGeometry } from '../store'
import type { Scenery } from '../types'

function onNum(s: Scenery, field: 'x' | 'y' | 'w' | 'd' | 'h', e: Event): void {
  const v = Number((e.target as HTMLInputElement).value)
  if (!Number.isFinite(v)) return
  const old = { x: s.x, y: s.y, w: s.w, d: s.d }
  s[field] = v
  updateSceneryGeometry(s, old)
}

function onName(s: Scenery, e: Event): void {
  s.name = (e.target as HTMLInputElement).value
}
</script>

<template>
  <div class="panel">
    <h2>布景(矩形板)</h2>
    <div v-for="s in state.sceneries" :key="s.id" class="row" :class="{ sel: state.selectedSceneryId === s.id }" @click="state.selectedSceneryId = s.id">
      <input class="name" :value="s.name" @input="onName(s, $event)" @click.stop />
      <label>x <input type="number" step="0.1" :value="s.x" @input="onNum(s, 'x', $event)" @click.stop /></label>
      <label>y <input type="number" step="0.1" :value="s.y" @input="onNum(s, 'y', $event)" @click.stop /></label>
      <label>宽 <input type="number" step="0.1" min="0.1" :value="s.w" @input="onNum(s, 'w', $event)" @click.stop /></label>
      <label>厚 <input type="number" step="0.1" min="0.05" :value="s.d" @input="onNum(s, 'd', $event)" @click.stop /></label>
      <label>高 <input type="number" step="0.05" min="0.05" :value="s.h" @input="onNum(s, 'h', $event)" @click.stop /></label>
      <button class="warn" @click.stop="removeScenery(s.id)">删</button>
    </div>
    <div v-if="state.lastUpdate" class="small">
      上次改动「{{ state.lastUpdate.movedName }}」: 重算 {{ state.lastUpdate.recomputed }} 个座位-目标判断, 跳过 {{ state.lastUpdate.skipped }} 个未受影响的
    </div>
  </div>
</template>

<style scoped>
.row {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  align-items: center;
  padding: 4px;
  border-radius: 6px;
  font-size: 12px;
}
.row.sel { background: #f0ece0; }
.row label { display: flex; align-items: center; gap: 2px; color: #6b6558; }
.name { width: 110px; }
</style>
