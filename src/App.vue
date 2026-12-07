<script setup lang="ts">
import { RouterView } from 'vue-router'
import LeaveDialog from './components/LeaveDialog.vue'
import DrillPanel from './components/DrillPanel.vue'
</script>

<template>
  <div class="app-shell">
    <aside class="brief-pane">
      <p class="brief-kicker">课程页样稿 · 左栏（固定不改）</p>
      <h1>练习说明：草稿离开规则演练</h1>
      <p class="brief-lead">
        右栏是三个可编辑草稿。所有离开动作——目录链接、面包屑、浏览器前进/后退——都会经过同一套离开规则。
      </p>
      <ol class="brief-list">
        <li>有改动时离开：可选择<strong>保存后离开</strong>、<strong>丢弃</strong>或<strong>留下</strong>。</li>
        <li>把内容改回已保存原文再离开，视为无改动，直接放行不弹窗。</li>
        <li>选择留下后，刚才的文本选区与滚动位置会被还原。</li>
        <li>保存途中再点别的去处：弹窗里能看到将要去哪，最终只落实一次离开。</li>
        <li>保存失败：已保存原稿和当前编辑稿都保留，可逐项核对后重试或丢弃。</li>
        <li>迟到的保存结果不会动到新打开的草稿；刷新只恢复已保存版本。</li>
      </ol>
      <p class="brief-foot">先在右下演练面板选好假保存模式，再按 README 的试跑步骤操作。</p>
    </aside>

    <main class="work-pane">
      <RouterView :key="$route.fullPath" />
    </main>

    <LeaveDialog />
    <DrillPanel />
  </div>
</template>
