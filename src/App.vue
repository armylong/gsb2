<script setup lang="ts">
import { computed } from 'vue';
import ControlPanel from './components/ControlPanel.vue';
import DialBoard from './components/DialBoard.vue';
import ReadoutPanel from './components/ReadoutPanel.vue';
import { EXERCISES } from './lib/presets';
import { useDialStore } from './lib/store';
import { computeShadow, polarHourLines, shadowTrack } from './lib/geometry';
import { clockToSolar, parseIsoDate } from './lib/time';

const { state, decl, daylightInfo, applyExercise } = useDialStore();

const dateObj = computed(() => parseIsoDate(state.dateIso));
const gnomon = computed(() => ({ kind: state.gnomonKind, length: state.gnomonLength }));
const board = computed(() => ({ size: state.boardSize, rotation: state.boardRotation }));

const single = computed(() => {
  const { hourAngle } = clockToSolar(dateObj.value, state.clockMinute, state.offsetMinutes);
  return computeShadow(state.lat, decl.value, hourAngle, gnomon.value, board.value);
});

const track = computed(() =>
  shadowTrack(state.lat, decl.value, gnomon.value, board.value, state.trackStep),
);

const hourLines = computed(() =>
  state.gnomonKind === 'polar' ? polarHourLines(state.lat, state.boardSize) : [],
);
const legacyHourLines = computed(() =>
  state.showLegacy ? polarHourLines(state.legacyLat, state.boardSize) : [],
);

const polarNight = computed(() => daylightInfo.value.kind === 'polar-night');

/**
 * 打印比例：A4 纵向可用宽约 186mm，舞台总宽 = 板 + 60mm 留白。
 * 不超宽时严格 1:1；超宽时等比缩小，核尺与板同步，几何比例不变。
 */
const printScale = computed(() => Math.min(1, 186 / (state.boardSize + 60)));

function doPrint() {
  window.print();
}
</script>

<template>
  <div class="app-shell">
    <header class="app-header">
      <h1>纸质日晷 · 浏览器校样台</h1>
      <p>
        水平底板 + 固定朝向晷针的课堂样例。屏幕缩放只改变显示大小；
        打印按毫米物理尺寸出图，核尺可直接量纸核验。
      </p>
    </header>

    <nav class="exercise-bar">
      <button
        v-for="ex in EXERCISES"
        :key="ex.id"
        class="exercise-chip"
        :class="{ active: state.exerciseId === ex.id }"
        @click="applyExercise(ex.id)"
      >
        {{ ex.title }}
      </button>
    </nav>

    <p class="no-print" style="color: var(--text-secondary); margin: -6px 0 16px">
      {{ EXERCISES.find((e) => e.id === state.exerciseId)?.description }}
    </p>

    <div class="workspace">
      <div class="controls-col">
        <ControlPanel />
      </div>

      <div class="print-col">
        <div class="panel dial-card">
          <!-- 打印抬头（屏幕也显示，保证所见即所得） -->
          <div class="proof-head">
            <div>
              <strong>日晷校样</strong>
              · {{ state.lat >= 0 ? '北纬' : '南纬' }} {{ Math.abs(state.lat).toFixed(2) }}°
              · {{ state.dateIso }}
              · {{ state.gnomonKind === 'polar' ? '极轴晷针' : '垂直晷针' }} {{ state.gnomonLength }} mm
            </div>
            <div class="proof-sub">
              板向 {{ state.boardRotation }}°（N 标偏真北顺时针） ·
              底板 {{ state.boardSize }} × {{ state.boardSize }} mm ·
              钟面偏移 {{ state.offsetMinutes }} 分钟 ·
              打印比例 {{ (printScale * 100).toFixed(0) }}%
              <template v-if="printScale >= 0.999">（1:1 实际尺寸，核尺可直接量纸）</template>
              <template v-else>（板超 A4 宽，整体等比缩小，核尺同步）</template>
              <template v-if="state.showLegacy">
                · 旧板 {{ state.legacyLat.toFixed(1) }}° / 转 {{ state.legacyRotation }}°
              </template>
            </div>
          </div>

          <div
            class="dial-stage"
            :style="{
              '--board-mm': state.boardSize + 'mm',
              '--screen-scale': state.screenScale,
            }"
          >
            <DialBoard
              :board-size="state.boardSize"
              :board-rotation="state.boardRotation"
              :gnomon-kind="state.gnomonKind"
              :lat="state.lat"
              :hour-lines="hourLines"
              :legacy-hour-lines="legacyHourLines"
              :show-legacy="state.showLegacy"
              :single="single"
              :track="track"
              :view-mode="state.viewMode"
              :polar-night="polarNight"
            />
          </div>

          <div class="legend">
            <span class="item">
              <span class="swatch" style="border-color: var(--gnomon)"></span>晷针（俯视）
            </span>
            <span class="item">
              <span class="swatch" style="border-color: var(--shadow)"></span>单时刻影线/影尖
            </span>
            <span v-if="state.viewMode === 'track'" class="item">
              <span class="swatch" style="border-color: var(--shadow-track)"></span>白天影迹
            </span>
            <span class="item">
              <span class="swatch" style="border-color: var(--hour-line)"></span>太阳时整数刻线
            </span>
            <span v-if="state.showLegacy" class="item">
              <span class="swatch" style="border-color: var(--legacy-line); border-top-style: dashed !important"></span>旧板刻线
            </span>
            <span class="item">
              <span class="swatch" style="border-color: var(--series-orange); border-top-style: dashed !important"></span>出界方向
            </span>
            <span class="item">
              <span class="swatch" style="border-color: var(--series-violet)"></span>真北参照
            </span>
          </div>
        </div>

        <ReadoutPanel class="readout-panel" :on-print="doPrint" />
      </div>
    </div>
  </div>
</template>

<style scoped>
.proof-head {
  margin-bottom: 10px;
  font-size: 13px;
}
.proof-sub {
  color: var(--text-secondary);
  font-size: 12px;
  margin-top: 2px;
}
.dial-card {
  margin-bottom: 16px;
}
/* 屏幕：物理毫米按 96dpi 换算再乘缩放；打印改用纯 mm（见全局 @media print） */
.dial-stage {
  width: calc((var(--board-mm) + 60mm) * var(--screen-scale));
  margin: 0 auto;
}
</style>
