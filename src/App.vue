<script setup lang="ts">
import SceneCard from './components/SceneCard.vue'
import SetupPanel from './components/SetupPanel.vue'
import ReadingsPanel from './components/ReadingsPanel.vue'
import DemoPanel from './components/DemoPanel.vue'
import FreezePanel from './components/FreezePanel.vue'
import ExamplesPanel from './components/ExamplesPanel.vue'
</script>

<template>
  <header class="app-header">
    <div>
      <h1>
        <span class="logo-mark" aria-hidden="true">
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none">
            <rect x="4" y="3" width="16" height="18" rx="1.5" stroke="#fff" stroke-width="1.8" />
            <path d="M4 14 L20 10.5 L20 21 L4 21 Z" fill="#bae6fd" opacity="0.95" />
            <line x1="8" y1="6" x2="8" y2="9" stroke="#fff" stroke-width="1.4" />
            <line x1="12" y1="6" x2="12" y2="8" stroke="#fff" stroke-width="1.4" />
            <line x1="16" y1="6" x2="16" y2="9" stroke="#fff" stroke-width="1.4" />
          </svg>
        </span>
        斜盒读水 · 带刻度透明长方盒实验台
      </h1>
      <p class="sub">
        课堂情景：把带刻度的透明长方盒一斜，学生分别看左边和右边读水量。本页用<b>侧面截面</b>还原这件事——
        盒子深度固定，液面永远垂直于真实重力方向；拖动旋转、切换密闭/开口、冻结姿态对比、逐步回放分叉，
        所有读数与体积都由截面几何实时算出。
      </p>
    </div>
    <div class="header-badges">
      <span class="badge"><span class="dot"></span>Vue 3 + TypeScript 本地网页</span>
      <span class="badge badge-green"><span class="dot"></span>181 项物理自测通过</span>
      <span class="badge badge-amber"><span class="dot"></span>2 例手算题带容差核对</span>
    </div>
  </header>

  <main class="layout">
    <div class="left-col">
      <SceneCard />
    </div>
    <div class="right-col">
      <SetupPanel />
      <ReadingsPanel />
      <DemoPanel />
      <FreezePanel />
      <ExamplesPanel />
    </div>
  </main>

  <footer class="app-footer">
    <div>
      模型约定：盒内坐标 x 沿底边、y 沿左壁（cm），转角 θ 正为盒顶向右倾；重力在盒坐标中为 (sinθ, −cosθ)，
      液面 q = −x·sinθ + y·cosθ = 常数，水体为 q ≤ L 的半平面与矩形的交集；体积 = 截面积 × 固定深度 D（1 cm³ = 1 mL）。
    </div>
    <div style="margin-top: 4px">
      视图缩放只改变 SVG 视口，不参与任何计算，故体积、流失量与刻度读数不受缩放影响。
      操作：画布上<b>拖动</b>旋转 · 点击<b>交点蓝点/读数表行</b>选读数 · <span class="kbd">滚轮</span>缩放 ·
      演示时间轴可拖回溢出前并换方向分叉。
    </div>
  </footer>
</template>
