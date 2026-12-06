<script setup lang="ts">
import { computed } from 'vue'
import { clearPaper, undoLastStamp, useDesk } from '../stores/useDesk'
import StampButton from '../components/StampButton.vue'
import StampPaper from '../components/StampPaper.vue'
import OperationLog from '../components/OperationLog.vue'
import GestureRepro from '../components/GestureRepro.vue'
import DurationSetting from '../components/DurationSetting.vue'

const desk = useDesk('dense')

interface DenseStation {
  id: string
  code: string
  label: string
}

const ROWS = 4
const COLS = 6
const stations = computed<DenseStation[]>(() =>
  Array.from({ length: ROWS * COLS }, (_, i) => {
    const row = Math.floor(i / COLS)
    const col = i % COLS
    const code = `${'ABCD'[row]}${col + 1}`
    return {
      id: `dense-${i}`,
      code,
      label: `密集格 ${code}`,
    }
  }),
)

function onUndo(): void {
  undoLastStamp(desk)
}
function onClear(): void {
  clearPaper(desk)
}
</script>

<template>
  <div class="page page--dense">
    <section class="dense-intro">
      <h1>密集按钮页：24 颗同款双手势按钮挤在一起</h1>
      <p>
        每一颗都是独立的 <code>StampButton</code>：各自记住当前章名、各自管理长按计时与选择面板。
        按钮间距很小，用来验证<strong>误触邻格、快速连点、在格内滑动</strong>时规则仍然一致——
        短按只盖当前章，长按才开选择，滚动/取消不留多余章。
      </p>
      <div class="dense-intro__actions">
        <button type="button" class="tool-btn" data-testid="dense-undo-btn" @click="onUndo">↩ 撤销上一章</button>
        <button type="button" class="tool-btn tool-btn--danger" data-testid="dense-clear-btn" @click="onClear">🗑 清空方格纸</button>
      </div>
    </section>

    <DurationSetting page-id="dense" label="密集页长按时长阈值（与滚动页分别设置）" />

    <section class="dense-grid-card" data-testid="dense-grid-card">
      <header class="dense-grid-card__head">
        <h2>按钮密网格（{{ stations.length }} 颗）</h2>
        <p>点格子 = 盖该格当前章名；在格子上按住 = 给这一格选章；右上角 ▾ 是键盘/鼠标的显式入口</p>
      </header>
      <div class="dense-grid" data-testid="dense-grid">
        <StampButton
          v-for="s in stations"
          :key="s.id"
          page-id="dense"
          :station-id="s.id"
          :station-label="s.label"
          :code="s.code"
          compact
          :data-testid="`station-${s.id}`"
        />
      </div>
      <p class="dense-grid-card__tip">
        提示：把长按时长调到 150ms 后，在格子上稍停就会弹选择；调到 1000ms 时，正常快速点按绝不会误开。
        面板会自动避让屏幕边缘并上下翻转。
      </p>
    </section>

    <GestureRepro page-id="dense" station-id="dense-0" other-station-id="dense-1" />

    <div class="dense-bottom-grid">
      <StampPaper
        page-id="dense"
        title="密集页 · 方格印纸"
        subtitle="24 个工位的印章都落在这里，悬停印章可看来自哪一格与手势号"
        variant="grid"
        :min-height="420"
      />
      <OperationLog page-id="dense" title="密集页操作记录" />
    </div>
  </div>
</template>

<style scoped>
.page--dense {
  display: flex;
  flex-direction: column;
  gap: 18px;
  padding-bottom: 40px;
}

.dense-intro {
  background: linear-gradient(135deg, #f4f9ff 0%, #e6f0fa 100%);
  border: 1px solid #c9dcef;
  border-radius: 22px;
  padding: 22px 24px;
  box-shadow: 0 12px 32px rgba(30, 60, 90, 0.1);
}

.dense-intro h1 {
  margin: 0;
  font-size: clamp(19px, 2.4vw, 26px);
  font-weight: 900;
  color: #1b3a57;
  line-height: 1.35;
}

.dense-intro p {
  margin: 10px 0 14px;
  font-size: 14px;
  line-height: 1.8;
  color: #3d5a78;
  max-width: 920px;
}

.dense-intro code {
  background: rgba(31, 97, 141, 0.1);
  border: 1px solid rgba(31, 97, 141, 0.2);
  border-radius: 6px;
  padding: 1px 6px;
  font-size: 12.5px;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  color: #1f618d;
}

.dense-intro__actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.tool-btn {
  font: inherit;
  font-size: 13.5px;
  font-weight: 800;
  padding: 10px 16px;
  border-radius: 12px;
  border: 1.5px solid #b9cfe4;
  background: #fff;
  color: #1f618d;
  cursor: pointer;
  transition: transform 0.08s ease, background 0.15s ease;
}

.tool-btn:hover { background: #eaf2f8; }
.tool-btn:active { transform: translateY(1px); }

.tool-btn--danger {
  background: #fdecea;
  border-color: #f1b0a7;
  color: #a93226;
}
.tool-btn--danger:hover { background: #fbd9d4; }

.dense-grid-card {
  background: #fffdf7;
  border: 1px solid #e0cdb2;
  border-radius: 20px;
  padding: 18px;
  box-shadow: 0 10px 30px rgba(80, 55, 30, 0.1);
}

.dense-grid-card__head h2 {
  margin: 0;
  font-size: 18px;
  font-weight: 900;
  color: #4a2f22;
}

.dense-grid-card__head p {
  margin: 4px 0 14px;
  font-size: 12.5px;
  color: #8a6a4c;
  line-height: 1.6;
}

.dense-grid {
  display: grid;
  grid-template-columns: repeat(6, minmax(0, 1fr));
  gap: 6px;
}

.dense-grid-card__tip {
  margin: 12px 2px 0;
  font-size: 12px;
  line-height: 1.7;
  color: #9a7150;
}

.dense-bottom-grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  gap: 18px;
  align-items: start;
}

@media (max-width: 980px) {
  .dense-bottom-grid {
    grid-template-columns: minmax(0, 1fr);
  }
}

@media (max-width: 480px) {
  .dense-grid {
    gap: 4px;
  }
}
</style>
