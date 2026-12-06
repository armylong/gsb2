<script setup lang="ts">
import DemoForm from './components/DemoForm.vue'
import TestPanel from './components/TestPanel.vue'
</script>

<template>
  <main class="page">
    <header class="page__head">
      <h1>小数录入控件</h1>
      <p>
        Vue 3 + TypeScript · 支持点/逗号两种小数习惯 · 录入中间态不被打断 ·
        bigint 步进无浮点误差
      </p>
      <ul class="page__points">
        <li>编辑中只有负号、分隔符或末尾零都可以继续输入, 页面不会提前改写</li>
        <li>粘贴出两种解释的文本(如 1.234)时弹出选择, 原文始终保留</li>
        <li>超精度 / 超范围 / 步长不合分别用不同颜色与图标区分</li>
        <li>失焦显示规范分组值, 聚焦回到可编辑草稿; 表单重置恢复全部草稿与提示</li>
        <li>两张表提交的都是同一套点号数值格式, 与显示习惯无关</li>
      </ul>
    </header>

    <div class="page__forms">
      <DemoForm locale="dot" title="演示表一 · 点小数习惯" />
      <DemoForm locale="comma" title="演示表二 · 逗号小数习惯" />
    </div>

    <TestPanel />
  </main>
</template>

<style>
:root {
  font-family: 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', system-ui,
    -apple-system, sans-serif;
  color: #1f2733;
  background: #f3f5f9;
}

* {
  box-sizing: border-box;
}

body {
  margin: 0;
}

.page {
  max-width: 1180px;
  margin: 0 auto;
  padding: 28px 24px 60px;
}

.page__head h1 {
  margin: 0 0 6px;
  font-size: 24px;
}

.page__head p {
  margin: 0 0 12px;
  color: #5b6675;
  font-size: 13.5px;
}

.page__points {
  margin: 0 0 24px;
  padding-left: 20px;
  color: #5b6675;
  font-size: 13px;
  line-height: 1.9;
}

.page__forms {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(420px, 1fr));
  gap: 18px;
  align-items: start;
}

@media (max-width: 900px) {
  .page__forms {
    grid-template-columns: 1fr;
  }
}
</style>
