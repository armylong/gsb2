<script setup lang="ts">
import { ref } from 'vue'
import OrderDialog from './components/OrderDialog.vue'
import SettingsDialog from './components/SettingsDialog.vue'
import StatusPanel from './components/StatusPanel.vue'

const orderOpen = ref(false)
const settingsOpen = ref(false)
const forceHideEntry = ref(false)

const toast = ref('')
let toastTimer: number | undefined

function showToast(message: string): void {
  toast.value = message
  if (toastTimer) window.clearTimeout(toastTimer)
  toastTimer = window.setTimeout(() => (toast.value = ''), 3500)
}

// 长页面填充内容, 用于验证开关两层后阅读位置不变
const fillerParagraphs = Array.from({ length: 18 }, (_, i) => i + 1)
</script>

<template>
  <div class="page-layout">
    <!-- data-app-root: 任意对话框打开时整体 inert -->
    <main data-app-root class="app-main">
      <h1>可复用对话框演示</h1>
      <p class="lead">
        Vue 3 + TypeScript，无第三方 UI 库。先把页面滚到中间，再打开对话框验证阅读位置保持。
      </p>

      <div class="entry-buttons">
        <button
          type="button"
          class="btn btn-primary btn-lg"
          data-testid="open-order"
          @click="orderOpen = true"
        >
          打开主框 A：新建订单（内含子框选择器）
        </button>
        <button
          type="button"
          class="btn btn-lg"
          data-testid="open-settings"
          @click="settingsOpen = true"
        >
          打开主框 B：偏好设置（长表单，结构不同）
        </button>
      </div>

      <section class="walkthrough">
        <h2>建议走一遍的路径</h2>
        <ol>
          <li>滚动到本页中部，点「主框 A」，在客户名称里输入一些文字。</li>
          <li>点「打开模板选择器」进入子框，改一下选项但先别应用，直接按 Esc：出现第三层确认框。</li>
          <li>确认框打开时连续按 Esc：只关确认框、只处理一次；选「继续编辑」回到子框且改动还在。</li>
          <li>再按 Esc → 选「放弃改动并关闭」，子框关闭，焦点回到「打开模板选择器」按钮，主框文字未丢。</li>
          <li>重开子框，选「不需要特殊要求」后应用；或先在右侧提示区勾选强制开关再应用：入口被收掉，焦点落到备注栏。</li>
          <li>关闭所有框，页面仍停在之前滚动到的位置。</li>
        </ol>
      </section>

      <section v-for="n in fillerParagraphs" :key="n" class="filler">
        <h2>阅读位置占位段落 {{ n }}</h2>
        <p>
          这一段用于把页面撑高。对话框打开时页面通过 position: fixed 锁定并记录 scrollY，
          全部关闭后精确还原；对话框自身则各自在框内滚动，底部操作按钮始终可以滚到。
        </p>
      </section>
    </main>

    <StatusPanel v-model:force-hide-entry="forceHideEntry" />

    <OrderDialog
      :open="orderOpen"
      :force-hide-entry="forceHideEntry"
      @close="orderOpen = false"
      @saved="showToast"
    />
    <SettingsDialog :open="settingsOpen" @close="settingsOpen = false" />

    <p v-if="toast" role="status" class="toast">{{ toast }}</p>
  </div>
</template>
