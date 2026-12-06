<script setup lang="ts">
import { CITIES, DATES } from '../lib/presets';
import { useDialStore } from '../lib/store';

const { state } = useDialStore();

const clockHourOptions = Array.from({ length: 24 }, (_, i) => i);
</script>

<template>
  <div class="panel">
    <h2>地点与日期</h2>
    <div class="field">
      <label>样例城市</label>
      <select
        :value="String(state.lat)"
        @change="state.lat = Number(($event.target as HTMLSelectElement).value)"
      >
        <option v-for="c in CITIES" :key="c.id" :value="c.lat">
          {{ c.name }}（{{ c.lat > 0 ? '北纬' : '南纬' }} {{ Math.abs(c.lat).toFixed(2) }}°）
        </option>
      </select>
    </div>
    <div class="field">
      <label>
        纬度（度，南纬为负）
        <span class="value">{{ state.lat.toFixed(2) }}°</span>
      </label>
      <input v-model.number="state.lat" type="range" min="-66" max="66" step="0.1" />
    </div>
    <div class="field">
      <label>虚构日期</label>
      <select v-model="state.dateIso">
        <option v-for="d in DATES" :key="d.id" :value="d.iso">
          {{ d.name }} · {{ d.iso }}
        </option>
      </select>
    </div>

    <h2 style="margin-top: 18px">晷针与底板</h2>
    <div class="field">
      <label>晷针构型</label>
      <div class="seg">
        <button
          :class="{ active: state.gnomonKind === 'polar' }"
          @click="state.gnomonKind = 'polar'"
        >极轴针</button>
        <button
          :class="{ active: state.gnomonKind === 'vertical' }"
          @click="state.gnomonKind = 'vertical'"
        >垂直针</button>
      </div>
    </div>
    <div class="field">
      <label>
        针长（mm）
        <span class="value">{{ state.gnomonLength }}</span>
      </label>
      <input v-model.number="state.gnomonLength" type="range" min="20" max="100" step="1" />
    </div>
    <div class="field">
      <label>
        方形底板边长（mm）
        <span class="value">{{ state.boardSize }}</span>
      </label>
      <input v-model.number="state.boardSize" type="range" min="60" max="180" step="5" />
    </div>
    <div class="field">
      <label>
        底板方向：N 标记偏真北
        <span class="value">{{ state.boardRotation > 0 ? '+' : '' }}{{ state.boardRotation }}°</span>
      </label>
      <input v-model.number="state.boardRotation" type="range" min="-45" max="45" step="1" />
    </div>

    <h2 style="margin-top: 18px">时间</h2>
    <div class="field">
      <label>
        钟面偏移（钟面 = 太阳时 + 偏移，分钟）
        <span class="value">{{ state.offsetMinutes > 0 ? '+' : '' }}{{ state.offsetMinutes }}</span>
      </label>
      <input v-model.number="state.offsetMinutes" type="range" min="-180" max="180" step="5" />
    </div>
    <div class="field">
      <label>视图</label>
      <div class="seg">
        <button
          :class="{ active: state.viewMode === 'single' }"
          @click="state.viewMode = 'single'"
        >单时刻</button>
        <button
          :class="{ active: state.viewMode === 'track' }"
          @click="state.viewMode = 'track'"
        >白天轨迹</button>
      </div>
    </div>
    <div v-if="state.viewMode === 'single'" class="field">
      <label>
        钟面时刻（{{ clockHourOptions.length }} 小时可调）
        <span class="value">
          {{ String(Math.floor(state.clockMinute / 60)).padStart(2, '0') }}:
          {{ String(state.clockMinute % 60).padStart(2, '0') }}
        </span>
      </label>
      <input v-model.number="state.clockMinute" type="range" min="0" max="1439" step="1" />
    </div>
    <div v-else class="field">
      <label>
        轨迹采样步长（分钟）
        <span class="value">{{ state.trackStep }}</span>
      </label>
      <input v-model.number="state.trackStep" type="range" min="10" max="60" step="5" />
    </div>

    <h2 style="margin-top: 18px">旧板对比</h2>
    <div class="field">
      <label class="switch-row">
        <input v-model="state.showLegacy" type="checkbox" />
        叠加按另一纬度刻好的旧板刻线
      </label>
    </div>
    <template v-if="state.showLegacy">
      <div class="field">
        <label>
          旧板刻线纬度
          <span class="value">{{ state.legacyLat.toFixed(1) }}°</span>
        </label>
        <input v-model.number="state.legacyLat" type="range" min="-60" max="60" step="0.1" />
      </div>
      <div class="field">
        <label>
          旧板整体转动
          <span class="value">{{ state.legacyRotation > 0 ? '+' : '' }}{{ state.legacyRotation }}°</span>
        </label>
        <input v-model.number="state.legacyRotation" type="range" min="-45" max="45" step="1" />
      </div>
    </template>

    <h2 style="margin-top: 18px">屏幕显示（不影响打印尺寸）</h2>
    <div class="field">
      <label>
        屏幕缩放
        <span class="value">{{ state.screenScale.toFixed(2) }}×</span>
      </label>
      <input v-model.number="state.screenScale" type="range" min="0.8" max="2.6" step="0.05" />
    </div>
  </div>
</template>

<style scoped>
.switch-row {
  display: flex !important;
  align-items: center;
  gap: 8px;
  font-size: 13px;
  color: var(--text-primary);
}
.switch-row input {
  accent-color: var(--series-blue);
}
</style>
