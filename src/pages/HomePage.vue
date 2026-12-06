<script setup lang="ts">
import { RouterLink } from 'vue-router'

const requirements = [
  '两个示例页：几行短输入的快速登记，与含多行说明、多个必填项的长需求表单；打开即聚焦合适字段，背景停止滚动。',
  '普通浏览器内模拟窄屏（390/360/320/桌面）、软键盘突然占用下半屏（含聚焦联动）与转屏；内容区滚动、操作区常驻，焦点行自动露出。',
  '底部操作区与错误摘要互相切换；错误摘要可跳到第一处错误继续改；弹层内表单自滚不带动背景，关闭后还原背景滚动位置。',
  '弹层内确认层接管退出键：Esc 先关最上层并把焦点还给打开它的控件；连续开关后焦点不会落在不可见内容里。',
  '可注入一次保存失败、一次 6.5s 迟到回执；关闭重开并继续修改后，旧回执只记录为“已忽略”，不会清空当前内容。',
  '窄屏与桌面都能走完全部流程；顶部“重新开始”一键复位，方便逐项复现。',
]
</script>

<template>
  <div class="demo-page home-page">
    <section class="page-hero">
      <span class="eyebrow">
        <svg viewBox="0 0 24 24" width="12" height="12" aria-hidden="true">
          <rect x="3" y="6" width="18" height="14" rx="3" fill="none" stroke="currentColor" stroke-width="2" />
          <path d="M3 10h18" stroke="currentColor" stroke-width="2" />
        </svg>
        Bottom Sheet · Keyboard Lab
      </span>
      <h1>小屏表单的底部弹层，<br />先回答“继续键还点得到吗”</h1>
      <p>
        这是一个 Vue 3 + TypeScript 的可运行组件实验：右侧控制台可以模拟窄屏、软键盘占用下半屏、转屏，
        并实时检测底部主按钮是否仍在键盘上方且可命中。两个示例覆盖短输入与长表单两类场景。
      </p>
      <RouterLink to="/short" class="btn btn--primary btn--lg btn--block" data-testid="home-start-short">
        从短表单开始
        <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
          <path d="M5 12h14m-6-6l6 6-6 6" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" />
        </svg>
      </RouterLink>
    </section>

    <div class="sample-grid">
      <RouterLink to="/short" class="sample-card-link" data-testid="card-short">
        <span class="sample-tag sample-tag--short">示例一 · 短表单</span>
        <h2>快速登记（4 行短输入）</h2>
        <p>姓名、手机号、城市、邀请码与一句备注。打开后焦点落在姓名，适合验证键盘弹起后“继续”键的可达性。</p>
        <span class="sample-cta">打开短表单示例 →</span>
      </RouterLink>

      <RouterLink to="/long" class="sample-card-link" data-testid="card-long">
        <span class="sample-tag sample-tag--long">示例二 · 长表单</span>
        <h2>项目需求登记（9 个字段 · 多个必填）</h2>
        <p>含多行说明、单选组、日期、长文本与协议勾选。用于验证错误摘要跳转、长距离滚动露出、失败与迟到回执防护。</p>
        <span class="sample-cta">打开长表单示例 →</span>
      </RouterLink>
    </div>

    <section class="page-card">
      <h2><span class="card-index">✓</span>六项验收怎么逐项复现</h2>
      <ul class="tip-list">
        <li v-for="(item, index) in requirements" :key="index">{{ item }}</li>
      </ul>
    </section>

    <section class="page-card">
      <h2><span class="card-index">i</span>在真机 / DevTools 里也能测</h2>
      <p>
        核心组件 <code>BottomSheet</code> 在 <code>keyboardInset="auto"</code>（默认）时监听
        <code>window.visualViewport</code>，真机软键盘弹起会自动抬升面板；本页右侧的键盘只是桌面浏览器里的等价模拟器，
        通过显式 <code>keyboardInset</code> 驱动同一套布局逻辑。
      </p>
      <p>
        用 Chrome DevTools 设备工具栏切到手机宽度，或直接把浏览器窗口拖窄，页面与弹层同样可用；
        顶部“重新开始”会清空两个示例的草稿与回执记录。
      </p>
    </section>
  </div>
</template>

<style scoped>
.home-page code {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 11.5px;
  background: #f2f4f7;
  border: 1px solid #e4e7ec;
  border-radius: 6px;
  padding: 1px 6px;
  color: #1d4ed8;
}
</style>
