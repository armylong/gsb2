<script setup lang="ts">
import { SETUPS } from '../domain/data'
import { state, currentSetup, currentSelection, currentWheelMm, selectGear, setWheelMm } from '../state'
</script>

<template>
<aside class="card card-pad stack" aria-label="输入与选择">
  <div class="field">
    <label for="setup">车型 / 配置</label>
    <select id="setup" v-model="state.setupId" class="control">
      <option v-for="s in SETUPS" :key="s.id" :value="s.id">
        {{ s.name }}
      </option>
    </select>
    <p class="small muted">{{ currentSetup().blurb }}</p>
  </div>

  <div class="field">
    <label for="ring">前盘</label>
    <select
      id="ring"
      class="control"
      :value="currentSelection().ringIndex"
      @change="selectGear({ ringIndex: Number(($event.target as HTMLSelectElement).value), cogIndex: currentSelection().cogIndex })"
    >
      <option v-for="(ring, i) in currentSetup().chainrings" :key="ring.id" :value="i">
        {{ ring.teeth }}T{{ i === 0 ? ' (小盘)' : i === currentSetup().chainrings.length - 1 ? ' (大盘)' : '' }}
      </option>
    </select>
  </div>

  <div class="field">
    <label for="cog">后飞轮</label>
    <select
      id="cog"
      class="control"
      :value="currentSelection().cogIndex"
      @change="selectGear({ ringIndex: currentSelection().ringIndex, cogIndex: Number(($event.target as HTMLSelectElement).value) })"
    >
      <template v-for="(cog, i) in currentSetup().cogs" :key="cog.teeth">
        <option :value="i">{{ cog.teeth }}T · 第 {{ i + 1 }} 片{{ i === 0 ? ' (最小)' : i === currentSetup().cogs.length - 1 ? ' (最大)' : '' }}</option>
      </template>
    </select>
  </div>

  <div class="field">
    <label for="wheel">轮周</label>
    <div class="range-row">
      <input
        id="wheel"
        type="range"
        :value="currentWheelMm()"
        min="1700"
        max="2400"
        step="5"
        @input="setWheelMm(Number(($event.target as HTMLInputElement).value))"
      />
      <span class="mono small" style="text-align: right">{{ state.wheelUnit === 'mm' ? currentWheelMm().toFixed(0) + ' mm' : (currentWheelMm() / 25.4).toFixed(2) + ' in' }}</span>
    </div>
    <div class="segmented" style="justify-self: start" aria-label="轮周单位">
      <button :aria-pressed="state.wheelUnit === 'mm'" @click="state.wheelUnit = 'mm'">mm</button>
      <button :aria-pressed="state.wheelUnit === 'in'" @click="state.wheelUnit = 'in'">英寸</button>
    </div>
  </div>

  <div class="field">
    <label for="cadence">踏频 (rpm)</label>
    <div class="range-row">
      <input id="cadence" v-model.number="state.cadenceRpm" type="range" min="40" max="130" step="1" />
      <span class="mono small" style="text-align: right">{{ state.cadenceRpm }} rpm</span>
    </div>
  </div>

  <hr class="divider" />

  <div class="field">
    <label for="target-speed">目标速度（用于找同速档）</label>
    <div class="range-row">
      <input
        id="target-speed"
        type="range"
        :min="state.speedUnit === 'kmh' ? 5 : 3"
        :max="state.speedUnit === 'kmh' ? 60 : 37"
        step="0.5"
        :value="state.speedUnit === 'kmh' ? state.targetSpeedKmh : state.targetSpeedKmh / 1.609344"
        @input="state.targetSpeedKmh = state.speedUnit === 'kmh' ? Number(($event.target as HTMLInputElement).value) : Number(($event.target as HTMLInputElement).value) * 1.609344"
      />
      <span class="mono small" style="text-align: right">
        {{ state.speedUnit === 'kmh' ? state.targetSpeedKmh.toFixed(1) + ' km/h' : (state.targetSpeedKmh / 1.609344).toFixed(1) + ' mph' }}
      </span>
    </div>
    <div class="segmented" style="justify-self: start" aria-label="速度单位">
      <button :aria-pressed="state.speedUnit === 'kmh'" @click="state.speedUnit = 'kmh'">km/h</button>
      <button :aria-pressed="state.speedUnit === 'mph'" @click="state.speedUnit = 'mph'">mph</button>
    </div>
  </div>

  <div class="field">
    <label for="tol">同速容差 ±%</label>
    <div class="range-row">
      <input id="tol" v-model.number="state.tolerancePct" type="range" min="0.5" max="10" step="0.5" />
      <span class="mono small" style="text-align: right">±{{ state.tolerancePct }}%</span>
    </div>
  </div>

  <p class="small muted" style="margin: 0">
    换单位或拖速度不会清掉已选的前盘/飞轮; 每辆车分别记住自己的选择。
  </p>
</aside>
</template>
