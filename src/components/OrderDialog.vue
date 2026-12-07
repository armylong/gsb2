<script setup lang="ts">
import { nextTick, ref, watch } from 'vue'
import BaseDialog from './BaseDialog.vue'
import TemplatePickerDialog from './TemplatePickerDialog.vue'

const props = defineProps<{
  open: boolean
  forceHideEntry: boolean
}>()

const emit = defineEmits<{ close: []; saved: [message: string] }>()

// ---- 表单状态留在本组件(对话框的父层), 子框 Teleport 开关不会重置它 ----
const customerName = ref('')
const deliveryType = ref('standard')
const remark = ref('')

// ---- 子框 ----
const pickerOpen = ref(false)
const appliedTemplate = ref('')
const entryGone = ref(false)

// ---- 焦点落点 ----
const entryButtonRef = ref<HTMLElement | null>(null)
const remarkRef = ref<HTMLElement | null>(null)

function onTemplateApply(payload: { label: string; hideEntry: boolean }): void {
  appliedTemplate.value = payload.label
  entryGone.value = payload.hideEntry
  // 入口将被 v-if 收掉时, 子框关闭后的通用焦点还原找不到入口;
  // 这里在入口移除的 DOM 更新完成后, 显式把焦点交到备注栏(表单内仍可操作的位置)
  if (payload.hideEntry) {
    void nextTick(() => {
      // 等两帧: 第一帧入口移除, 第二帧子框 Teleport 卸载并解除 inert
      requestAnimationFrame(() => {
        requestAnimationFrame(() => remarkRef.value?.focus({ preventScroll: true }))
      })
    })
  }
}

// 每次重新打开主框时重置入口区, 让「入口消失」演示可重复触发;
// 表单录入字段不在此重置 —— 对话框开关期间文字始终保留
watch(
  () => props.open,
  (open) => {
    if (open) {
      entryGone.value = false
      appliedTemplate.value = ''
      pickerOpen.value = false
    }
  },
)

function submitForm(): void {
  emit(
    'saved',
    `订单草稿已保存：客户「${customerName.value || '未填写'}」` +
      (appliedTemplate.value ? `，模板「${appliedTemplate.value}」` : ''),
  )
}
</script>

<template>
  <BaseDialog
    :open="open"
    kind="主框 A"
    title="新建订单"
    :restore-entry="entryButtonRef"
    :restore-fallback="remarkRef"
    @close="emit('close')"
  >
    <div class="form-row">
      <label for="order-customer">客户名称</label>
      <input
        id="order-customer"
        v-model="customerName"
        type="text"
        data-autofocus
        placeholder="在这里输入的文字, 开关子框后仍然保留"
      />
    </div>

    <div class="form-row">
      <label for="order-delivery">配送方式</label>
      <select id="order-delivery" v-model="deliveryType">
        <option value="standard">标准配送（3-5 天）</option>
        <option value="express">加急配送（次日达）</option>
        <option value="pickup">门店自提</option>
      </select>
    </div>

    <!-- 入口区: 被选项收掉后 v-if 移除, 焦点自动落到兜底元素(备注栏) -->
    <div v-if="!entryGone" class="form-row entry-section">
      <span class="field-label">特殊要求</span>
      <button
        ref="entryButtonRef"
        type="button"
        class="btn btn-ghost"
        @click="pickerOpen = true"
      >
        打开模板选择器（子框）
      </button>
      <p v-if="appliedTemplate" class="applied-tip">
        已应用：{{ appliedTemplate }}
      </p>
    </div>

    <div class="form-row">
      <label for="order-remark">备注</label>
      <textarea
        ref="remarkRef"
        id="order-remark"
        v-model="remark"
        rows="3"
        placeholder="入口被收掉后, 焦点会回到这里"
      />
    </div>

    <TemplatePickerDialog
      :open="pickerOpen"
      :force-hide-entry="forceHideEntry"
      @close="pickerOpen = false"
      @apply="onTemplateApply"
    />

    <template #footer>
      <button type="button" class="btn" @click="emit('close')">关闭</button>
      <button type="button" class="btn btn-primary" @click="submitForm">
        保存草稿
      </button>
    </template>
  </BaseDialog>
</template>
