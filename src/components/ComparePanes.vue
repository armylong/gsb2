<script setup lang="ts">
import type { DemoStore } from '../store'
import CoordinatePane from './CoordinatePane.vue'
import type { Point } from '../core/geometry'

const props = defineProps<{ store: DemoStore }>()
const s = props.store

function onTap(point: Point) {
  s.tapTargetPane(point)
}
</script>

<template>
  <section class="compare panel" aria-label="标定前后对照">
    <header class="compare-head">
      <div>
        <h2 class="compare-title">同一底图上的前后对照</h2>
        <p class="compare-sub">
          两块区域画的是同一套目标点。左：设备上报的原始读数；右：代入标定矩阵后的落点。原始读数永远保留为浅色小点。
        </p>
      </div>
      <div class="legend" aria-label="图例">
        <span class="legend-item"><span class="lg-dot" style="background: var(--series-1)" />目标点</span>
        <span class="legend-item"><span class="lg-dot" style="background: var(--series-2)" />原始读数</span>
        <span class="legend-item"><span class="lg-dot" style="background: var(--series-3)" />校正后落点</span>
        <span class="legend-item"><span class="lg-diamond" style="border-color: var(--series-7)" />测试点</span>
        <span class="legend-item"><span class="lg-dash" />已禁用</span>
      </div>
    </header>

    <div class="panes">
      <CoordinatePane
        class="pane-left"
        :style="{ flexBasis: s.paneAWidth + '%' }"
        :store="s"
        mode="before"
      />
      <CoordinatePane
        class="pane-right"
        :style="{ flexBasis: s.paneBWidth + '%' }"
        :store="s"
        mode="after"
        interactive
        @tap="onTap"
      />
    </div>

    <div class="compare-foot">
      <label class="split">
        <span class="field-label">区域宽度（仅影响显示）<b>{{ s.paneAWidth }}% / {{ s.paneBWidth }}%</b></span>
        <input
          type="range"
          min="25"
          max="75"
          step="1"
          :value="s.paneAWidth"
          aria-label="调整两块区域的显示宽度"
          @input="
            (e) => {
              const v = Number((e.target as HTMLInputElement).value)
              s.setPaneWidths(v, 100 - v)
            }
          "
        />
      </label>
      <div class="scale-note">
        <p>
          缩小窗口、拖动上面的滑块或换屏幕尺寸，只改变<strong>显示比例</strong>；逻辑坐标与误差数值不变，测出来的位置仍是同一处。
        </p>
        <p class="stage-line">
          两块区域共用同一逻辑坐标系（1000×600）；窗口大小只影响渲染像素
        </p>
      </div>
    </div>
  </section>
</template>

<style scoped>
.compare {
  display: flex;
  flex-direction: column;
  gap: 0;
  padding-bottom: 2px;
}

.compare-head {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  padding: 14px 16px 10px;
}

.compare-title {
  margin: 0;
  font-size: 15.5px;
  font-weight: 650;
}

.compare-sub {
  margin: 3px 0 0;
  font-size: 12.5px;
  color: var(--text-secondary);
  max-width: 68ch;
}

.legend {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  font-size: 11.5px;
  color: var(--text-secondary);
  align-items: center;
}

.legend-item {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}

.lg-dot {
  width: 9px;
  height: 9px;
  border-radius: 50%;
}

.lg-diamond {
  width: 9px;
  height: 9px;
  border: 2px solid;
  transform: rotate(45deg);
}

.lg-dash {
  width: 16px;
  height: 0;
  border-top: 2px dashed var(--text-muted);
}

.panes {
  display: flex;
  gap: 12px;
  padding: 0 16px;
  align-items: flex-start;
}

.pane-left,
.pane-right {
  flex-grow: 1;
  flex-shrink: 1;
  flex-basis: 50%;
  min-width: 220px;
}

.compare-foot {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 16px;
  padding: 10px 16px 4px;
}

.split {
  display: flex;
  flex-direction: column;
  gap: 2px;
  width: min(280px, 100%);
}

.scale-note {
  margin: 0;
  font-size: 11.5px;
  color: var(--text-muted);
  max-width: 60ch;
}

@media (max-width: 980px) {
  .panes {
    flex-direction: column;
  }
  .pane-left,
  .pane-right {
    flex-basis: auto !important;
  }
}
</style>
