<script setup lang="ts">
import TopBar from './components/TopBar.vue'
import BoardSvg from './components/BoardSvg.vue'
import ControlPanel from './components/ControlPanel.vue'
import ReadoutPanel from './components/ReadoutPanel.vue'
import TilePanel from './components/TilePanel.vue'
import HistoryPanel from './components/HistoryPanel.vue'
</script>

<template>
  <div class="page">
    <TopBar />

    <main class="layout">
      <div class="layout__board">
        <BoardSvg />
        <div class="legend">
          <span><i class="sw sw--blue"></i>竖选（蓝）</span>
          <span><i class="sw sw--orange"></i>横选（橙）</span>
          <span><i class="sw sw--purple"></i>交叠</span>
          <span><i class="sw sw--tile"></i>透明小片</span>
          <span><i class="sw sw--cut"></i>框外/对不齐</span>
        </div>
      </div>

      <div class="layout__side">
        <ControlPanel />
        <ReadoutPanel />
        <TilePanel />
      </div>
    </main>

    <HistoryPanel />

    <footer class="foot">
      所有长度、面积均为整数比精确分数（如 1/3、2/5），界面不显示近似小数；
      板面按固定物理比例尺绘制，单位框变窄时染色片的视觉大小保持不变。
    </footer>
  </div>
</template>

<style scoped>
.page { max-width: 1280px; margin: 0 auto; padding: 20px 22px 40px; }
.layout {
  display: grid; grid-template-columns: minmax(0, 1.15fr) minmax(320px, 1fr);
  gap: 18px; margin-top: 14px; align-items: start;
}
.layout__board {
  background: #fff; border: 1px solid #e9ecef; border-radius: 12px; padding: 12px;
  position: sticky; top: 12px;
}
.layout__side { display: flex; flex-direction: column; gap: 16px; min-width: 0; }
.legend {
  display: flex; gap: 16px; flex-wrap: wrap;
  padding: 8px 12px; font-size: 12.5px; color: #495057;
  border-top: 1px dashed #dee2e6;
}
.legend span { display: inline-flex; align-items: center; gap: 6px; }
.sw { width: 16px; height: 16px; border-radius: 4px; display: inline-block; border: 1px solid rgba(0,0,0,.15); }
.sw--blue { background: rgba(56,118,217,.45); }
.sw--orange { background: rgba(232,140,52,.45); }
.sw--purple { background: rgba(124,77,170,.55); }
.sw--tile { background: rgba(46,160,98,.35); }
.sw--cut {
  background: repeating-linear-gradient(45deg, rgba(214,69,69,.35) 0 4px, #fff 4px 8px);
  border-color: #d64545;
}
.foot {
  margin-top: 20px; text-align: center; font-size: 12px; color: #adb5bd; line-height: 1.7;
}
@media (max-width: 960px) {
  .layout { grid-template-columns: 1fr; }
  .layout__board { position: static; }
}
</style>
