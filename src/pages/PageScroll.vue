<script setup lang="ts">
import { clearPaper, undoLastStamp, useDesk } from '../stores/useDesk'
import StampButton from '../components/StampButton.vue'
import StampPaper from '../components/StampPaper.vue'
import OperationLog from '../components/OperationLog.vue'
import GestureRepro from '../components/GestureRepro.vue'
import DurationSetting from '../components/DurationSetting.vue'

const desk = useDesk('scroll')

function onUndo(): void {
  undoLastStamp(desk)
}
function onClear(): void {
  clearPaper(desk)
}

const manualChecklist = [
  '手机真机（或浏览器设备模拟）：在主按钮上快速轻点，纸上只多一枚章，记录只有一条「单击盖章」。',
  '按住不动到阈值：章名选择出现；继续拖到某个章名上松手，只换章、不盖章；再单击按钮盖的是新章名。',
  '按住后上下滑动让页面滚动：长按计时取消，滚动照常；松手后纸上没有多余章。',
  '按住后把手指滑到面板/按钮范围外再松手：选择取消，记录里有「取消选择」或「手势中止」。',
  '键盘：Tab 到主按钮按 Enter 盖章；按 Alt+↓ 或 Tab 到 ▾ 按钮打开选择，↑↓ 切换、Enter 选定、Esc 取消，焦点都回到主按钮。',
  '连续快速操作两个工位、中途让一指被系统取消、或切走页面再回来：看对账条与记录是否仍然一一对应。',
]
</script>

<template>
  <div class="page page--scroll">
    <!-- 教学说明 -->
    <section class="teach-card">
      <h1 class="teach-card__title">一颗按钮，两个手势：单击盖样章，按住选章名</h1>
      <p class="teach-card__lead">
        手机上最常见的事故是：<strong>长按把章名选择打开了，松手后浏览器补发的 click 又触发了一次盖章</strong>，
        于是「两件事都做了」。本练习用 Pointer Events 统一触屏 / 鼠标 / 触控笔，
        并用手势状态机 + 尾随 click 抑制保证<strong>一次手势只生效一项</strong>。
      </p>
      <div class="rule-grid">
        <div class="rule-item">
          <span class="rule-item__icon rule-item__icon--tap" aria-hidden="true">点</span>
          <div>
            <h3>短按（&lt; 阈值）</h3>
            <p>松手后的 click 执行普通操作：在练习纸上盖当前章名。键盘 Enter/Space 走同一条路。</p>
          </div>
        </div>
        <div class="rule-item">
          <span class="rule-item__icon rule-item__icon--hold" aria-hidden="true">按</span>
          <div>
            <h3>长按（≥ 阈值）</h3>
            <p>才出现章名选择；当前手势里可拖动换章名松手选定，也可松手后再点。长按的尾巴 click 会被吞掉。</p>
          </div>
        </div>
        <div class="rule-item">
          <span class="rule-item__icon rule-item__icon--abort" aria-hidden="true">滚</span>
          <div>
            <h3>滚动 / 滑出 / 取消 / 失焦</h3>
            <p>位移超过容差或收到 pointercancel、blur 即中止手势，不阻挡原生滚动，绝不补盖多余的章。</p>
          </div>
        </div>
      </div>
    </section>

    <div class="layout-grid">
      <!-- 左列：操作台 -->
      <div class="col-controls">
        <section class="panel station-panel" data-testid="station-panel-scroll">
          <header class="panel__head">
            <h2>手势练习台</h2>
            <p>两套同类组件并排，各自记住章名、各自管理焦点与面板</p>
          </header>

          <div class="station-row">
            <div class="station-slot">
              <StampButton
                page-id="scroll"
                station-id="scroll-main"
                station-label="一号台"
                data-testid="station-scroll-main"
              />
              <p class="station-slot__note">主练习按钮：单击盖章 · 长按选章 · Alt+↓ 键盘选章</p>
            </div>
            <div class="station-slot">
              <StampButton
                page-id="scroll"
                station-id="scroll-2"
                station-label="二号台"
                data-testid="station-scroll-2"
              />
              <p class="station-slot__note">旁边另一套同类组件：选章、焦点、记录互不干扰</p>
            </div>
          </div>

          <div class="toolbar">
            <button type="button" class="tool-btn" data-testid="undo-btn" @click="onUndo">
              ↩ 撤销上一章
            </button>
            <button type="button" class="tool-btn tool-btn--danger" data-testid="clear-paper-btn" @click="onClear">
              🗑 清空练习纸
            </button>
            <span class="toolbar__hint">撤销/清空都会写进记录，对账仍可追踪</span>
          </div>
        </section>

        <DurationSetting page-id="scroll" />

        <GestureRepro page-id="scroll" station-id="scroll-main" other-station-id="scroll-2" />
      </div>

      <!-- 右列：纸 + 记录 -->
      <div class="col-paper">
        <StampPaper
          page-id="scroll"
          title="练习纸 · 纵向滚动页"
          subtitle="这一页可以整体上下滚动；在按钮上按住后滑动即可测试滚动中止"
          :min-height="560"
        />
        <OperationLog page-id="scroll" />
      </div>
    </div>

    <!-- 滚动测试 + 自测清单：让页面足够长，方便真机纵向滚动 -->
    <section class="scroll-probe" data-testid="scroll-probe">
      <h2>纵向滚动测试区</h2>
      <p>
        把页面滚到能同时看到「一号台」按钮和这里的位置，手指按在一号台按钮上，
        不松手直接上下拖动：页面应当正常滚动，长按计时被取消；回到按钮上松手，
        纸上<strong>不会</strong>多出印章，记录里会出现一条「手势中止（滚动/滑出…）」。
      </p>
      <div class="scroll-probe__spacer" aria-hidden="true">
        <span>↓ 继续向下滚动，页面有足够的纵向长度 ↓</span>
      </div>
      <ol class="checklist">
        <li v-for="(item, i) in manualChecklist" :key="i" class="checklist__item">
          <span class="checklist__box" aria-hidden="true">{{ i + 1 }}</span>
          <span>{{ item }}</span>
        </li>
      </ol>
    </section>
  </div>
</template>

<style scoped>
.page--scroll {
  display: flex;
  flex-direction: column;
  gap: 18px;
  padding-bottom: 40px;
}

.teach-card {
  background: linear-gradient(135deg, #fffdf7 0%, #f8eeda 100%);
  border: 1px solid #e0cdb2;
  border-radius: 22px;
  padding: 22px 24px;
  box-shadow: 0 12px 32px rgba(80, 55, 30, 0.1);
}

.teach-card__title {
  margin: 0;
  font-size: clamp(20px, 2.6vw, 28px);
  font-weight: 900;
  color: #4a2f22;
  line-height: 1.35;
  letter-spacing: 0.02em;
}

.teach-card__lead {
  margin: 10px 0 16px;
  font-size: 14px;
  line-height: 1.8;
  color: #6b4c35;
  max-width: 880px;
}

.rule-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(240px, 1fr));
  gap: 12px;
}

.rule-item {
  display: flex;
  gap: 12px;
  align-items: flex-start;
  background: rgba(255, 255, 255, 0.72);
  border: 1px solid #ecdcc2;
  border-radius: 16px;
  padding: 14px;
}

.rule-item__icon {
  flex: none;
  width: 42px;
  height: 42px;
  border-radius: 12px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 18px;
  font-weight: 900;
  color: #fff;
}

.rule-item__icon--tap { background: #c0392b; }
.rule-item__icon--hold { background: #1f618d; }
.rule-item__icon--abort { background: #b9770e; }

.rule-item h3 {
  margin: 0 0 4px;
  font-size: 14.5px;
  color: #4a2f22;
}

.rule-item p {
  margin: 0;
  font-size: 12.5px;
  line-height: 1.65;
  color: #7a5c40;
}

.layout-grid {
  display: grid;
  grid-template-columns: minmax(0, 460px) minmax(0, 1fr);
  gap: 18px;
  align-items: start;
}

.col-controls,
.col-paper {
  display: flex;
  flex-direction: column;
  gap: 18px;
  min-width: 0;
}

.panel {
  background: #fffdf7;
  border: 1px solid #e0cdb2;
  border-radius: 20px;
  padding: 18px;
  box-shadow: 0 10px 30px rgba(80, 55, 30, 0.1);
}

.panel__head h2 {
  margin: 0;
  font-size: 18px;
  font-weight: 900;
  color: #4a2f22;
}

.panel__head p {
  margin: 4px 0 14px;
  font-size: 12.5px;
  color: #8a6a4c;
}

.station-row {
  display: flex;
  flex-wrap: wrap;
  gap: 14px;
}

.station-slot {
  flex: 1 1 240px;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.station-slot :deep(.stamp-control) {
  width: 100%;
}

.station-slot__note {
  margin: 0;
  font-size: 11.5px;
  line-height: 1.5;
  color: #9a7150;
}

.toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  margin-top: 16px;
  padding-top: 14px;
  border-top: 1px dashed #e0cdb2;
}

.tool-btn {
  font: inherit;
  font-size: 13.5px;
  font-weight: 800;
  padding: 10px 16px;
  border-radius: 12px;
  border: 1.5px solid #d9c3a8;
  background: #f7eddc;
  color: #6f4430;
  cursor: pointer;
  transition: transform 0.08s ease, background 0.15s ease;
}

.tool-btn:hover { background: #eedfc6; }
.tool-btn:active { transform: translateY(1px); }

.tool-btn--danger {
  background: #fdecea;
  border-color: #f1b0a7;
  color: #a93226;
}
.tool-btn--danger:hover { background: #fbd9d4; }

.toolbar__hint {
  font-size: 11.5px;
  color: #a08464;
  flex-basis: 100%;
}

.scroll-probe {
  background: #fffdf7;
  border: 1px solid #e0cdb2;
  border-radius: 20px;
  padding: 20px 24px;
  box-shadow: 0 10px 30px rgba(80, 55, 30, 0.08);
}

.scroll-probe h2 {
  margin: 0 0 8px;
  font-size: 18px;
  font-weight: 900;
  color: #4a2f22;
}

.scroll-probe > p {
  margin: 0;
  font-size: 13.5px;
  line-height: 1.8;
  color: #6b4c35;
  max-width: 900px;
}

.scroll-probe__spacer {
  height: 150px;
  margin: 16px 0;
  border-radius: 14px;
  border: 2px dashed #ddc9a8;
  background: repeating-linear-gradient(
    -45deg,
    #faf3e6,
    #faf3e6 14px,
    #f5ead6 14px,
    #f5ead6 28px
  );
  display: flex;
  align-items: center;
  justify-content: center;
  color: #a98a63;
  font-size: 13px;
  font-weight: 700;
  text-align: center;
  padding: 12px;
}

.checklist {
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(300px, 1fr));
  gap: 10px;
  counter-reset: none;
}

.checklist__item {
  display: flex;
  gap: 10px;
  align-items: flex-start;
  font-size: 13px;
  line-height: 1.7;
  color: #5d4433;
  background: #fbf4e7;
  border: 1px solid #ecdfc8;
  border-radius: 14px;
  padding: 12px 14px;
}

.checklist__box {
  flex: none;
  width: 22px;
  height: 22px;
  border-radius: 7px;
  background: #6f4430;
  color: #fff8ec;
  font-size: 12px;
  font-weight: 900;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  margin-top: 2px;
}

@media (max-width: 980px) {
  .layout-grid {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
