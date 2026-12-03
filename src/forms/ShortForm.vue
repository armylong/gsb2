<script setup lang="ts">
/**
 * 示例表单一：短表单（单页）。
 * 演示同一套 error-nav 内核在最简单表单上的用法：
 * 提交 → 顶部摘要列出全部问题（含 ~900ms 延迟的预约码查重）→
 * 点摘要聚焦字段 → 边改边更新 → 字段旁「下一项」键盘串联 → 重新提交回摘要/成功。
 */
import { nextTick, onMounted, reactive, ref, watch } from 'vue'
import ErrorSummary from '../error-nav/ErrorSummary.vue'
import FieldError from '../error-nav/FieldError.vue'
import NextIssueButton from '../error-nav/NextIssueButton.vue'
import { createErrorHub, FormErrorController, fieldDomId } from '../error-nav'
import {
  buildShortAsyncTasks,
  createShortDemoState,
  createShortEmptyState,
  SHORT_KEYS as K,
  validateShortForm,
  type ShortFormState,
} from './shortForm'

const rootRef = ref<HTMLElement | null>(null)
const successTitleRef = ref<HTMLElement | null>(null)

const hub = createErrorHub()
const form = reactive<ShortFormState>(createShortDemoState())

const controller = new FormErrorController<ShortFormState>({
  hub,
  getState: () => form,
  validate: validateShortForm,
  buildAsyncTasks: buildShortAsyncTasks,
  rerunDebounceMs: 350,
})

hub.attachRoot(rootRef.value)

onMounted(() => hub.attachRoot(rootRef.value))

// 成功态出现后把焦点移到成功标题，键盘用户不会停在已消失的摘要上
watch(
  () => controller.success.value,
  (ok) => {
    if (ok) void nextTick(() => successTitleRef.value?.focus())
  },
)

function onInput(field: keyof ShortFormState, errorKey: string, e: Event): void {
  form[field] = (e.target as HTMLInputElement).value as ShortFormState[keyof ShortFormState]
  controller.notifyChange(errorKey)
}

async function onSubmit(): Promise<void> {
  await controller.submit()
}

function loadDemoDraft(): void {
  controller.reset()
  Object.assign(form, createShortDemoState())
}

function loadEmptyForm(): void {
  controller.reset()
  Object.assign(form, createShortEmptyState())
}

/** 把控件与错误文案关联起来（aria-invalid / aria-describedby） */
function ariaAttrs(fieldKey: string): Record<string, string | undefined> {
  const invalid = hub.isFieldInvalid(fieldKey)
  return {
    'aria-invalid': invalid ? 'true' : undefined,
    'aria-describedby': invalid ? fieldDomId(fieldKey) : undefined,
  }
}
</script>

<template>
  <div class="form-page">
    <header class="form-page__header">
      <p class="eyebrow">示例表单 A · 单页短表单</p>
      <h1>学院展板介绍 · 基础信息登记</h1>
      <p class="form-page__desc">
        一份预填了问题的草稿。点击「提交演练」后，顶部会集中列出所有需处理项；
        点摘要条目可直接跳到对应字段。所有操作都可以只用键盘完成。
      </p>
    </header>

    <ErrorSummary :hub="hub" noun="问题" />

    <div class="demo-toolbar">
      <span class="demo-toolbar__note">
        <span class="dot dot--warn" aria-hidden="true"></span>
        示例草稿包含：标题过短、主办单位空白、电话/邮箱格式错误、预约码被模拟服务占用。
      </span>
      <div class="demo-toolbar__actions">
        <button type="button" class="btn btn--ghost btn--small" @click="loadDemoDraft">
          恢复示例问题草稿
        </button>
        <button type="button" class="btn btn--ghost btn--small" @click="loadEmptyForm">
          清空重填
        </button>
      </div>
    </div>

    <div v-if="controller.success.value" class="success-card" role="status">
      <h2 ref="successTitleRef" tabindex="-1" class="success-card__title">
        <span class="success-card__check" aria-hidden="true">✓</span>
        提交成功：所有检查均已通过
      </h2>
      <p>同步规则与本地延迟检查（含预约码查重）都没有发现问题。</p>
      <button type="button" class="btn btn--primary" @click="loadDemoDraft">
        恢复问题草稿，再演练一次
      </button>
    </div>

    <form
      ref="rootRef"
      class="form-card"
      novalidate
      @submit.prevent="onSubmit"
    >
      <fieldset class="field-group">
        <legend class="field-group__legend">展板信息</legend>

        <div class="field">
          <label class="field__label" for="sf-title">
            展板标题 <span class="req" aria-hidden="true">*</span>
          </label>
          <input
            id="sf-title"
            class="input"
            type="text"
            data-field-key="short.title"
            :value="form.title"
            placeholder="例如：智能学院成果展"
            autocomplete="off"
            v-bind="ariaAttrs(K.title)"
            @input="onInput('title', K.title, $event)"
          />
          <FieldError :hub="hub" :field-key="K.title" />
          <NextIssueButton :hub="hub" :field-key="K.title" />
        </div>

        <div class="field">
          <label class="field__label" for="sf-org">
            主办 / 承办单位 <span class="req" aria-hidden="true">*</span>
          </label>
          <input
            id="sf-org"
            class="input"
            type="text"
            data-field-key="short.org"
            :value="form.org"
            placeholder="例如：计算机学院团委"
            autocomplete="organization"
            v-bind="ariaAttrs(K.org)"
            @input="onInput('org', K.org, $event)"
          />
          <FieldError :hub="hub" :field-key="K.org" />
          <NextIssueButton :hub="hub" :field-key="K.org" />
        </div>
      </fieldset>

      <fieldset class="field-group">
        <legend class="field-group__legend">联系方式</legend>

        <div class="field">
          <label class="field__label" for="sf-contact">
            联系人 <span class="req" aria-hidden="true">*</span>
          </label>
          <input
            id="sf-contact"
            class="input"
            type="text"
            data-field-key="short.contactName"
            :value="form.contactName"
            placeholder="例如：李老师"
            autocomplete="name"
            v-bind="ariaAttrs(K.contactName)"
            @input="onInput('contactName', K.contactName, $event)"
          />
          <FieldError :hub="hub" :field-key="K.contactName" />
          <NextIssueButton :hub="hub" :field-key="K.contactName" />
        </div>

        <div class="field-grid">
          <div class="field">
            <label class="field__label" for="sf-phone">
              联系电话 <span class="req" aria-hidden="true">*</span>
            </label>
            <input
              id="sf-phone"
              class="input"
              type="tel"
              data-field-key="short.phone"
              :value="form.phone"
              placeholder="11 位手机号或 010-88886666"
              autocomplete="tel"
              v-bind="ariaAttrs(K.phone)"
              @input="onInput('phone', K.phone, $event)"
            />
            <FieldError :hub="hub" :field-key="K.phone" />
            <NextIssueButton :hub="hub" :field-key="K.phone" />
          </div>

          <div class="field">
            <label class="field__label" for="sf-email">
              联系邮箱 <span class="req" aria-hidden="true">*</span>
            </label>
            <input
              id="sf-email"
              class="input"
              type="email"
              data-field-key="short.email"
              :value="form.email"
              placeholder="name@college.edu.cn"
              autocomplete="email"
              v-bind="ariaAttrs(K.email)"
              @input="onInput('email', K.email, $event)"
            />
            <FieldError :hub="hub" :field-key="K.email" />
            <NextIssueButton :hub="hub" :field-key="K.email" />
          </div>
        </div>
      </fieldset>

      <fieldset class="field-group">
        <legend class="field-group__legend">预约编号</legend>

        <div class="field">
          <label class="field__label" for="sf-code">
            预约码 <span class="req" aria-hidden="true">*</span>
            <span class="field__hint">提交后会调用本地模拟查重（约 0.9 秒延迟）</span>
          </label>
          <input
            id="sf-code"
            class="input input--code"
            type="text"
            data-field-key="short.bookingCode"
            :value="form.bookingCode"
            placeholder="ZB-1024"
            autocomplete="off"
            spellcheck="false"
            v-bind="ariaAttrs(K.bookingCode)"
            @input="onInput('bookingCode', K.bookingCode, $event)"
          />
          <FieldError :hub="hub" :field-key="K.bookingCode" />
          <NextIssueButton :hub="hub" :field-key="K.bookingCode" />
        </div>
      </fieldset>

      <div class="form-actions">
        <button type="submit" class="btn btn--primary btn--large">
          提交演练
        </button>
        <p class="form-actions__hint">
          提交后焦点会移到顶部摘要；Tab 到条目按回车即可定位。键盘快捷键：摘要内 ↑/↓ 切换条目。
        </p>
      </div>
    </form>
  </div>
</template>
