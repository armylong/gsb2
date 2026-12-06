<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import BottomSheet from '../components/BottomSheet.vue'
import ConfirmDialog from '../components/ConfirmDialog.vue'
import FieldItem from '../components/FieldItem.vue'
import ErrorSummary, { type ErrorItem } from '../components/ErrorSummary.vue'
import { effectiveKbHeight, lab, requestReset } from '../lab/labStore'
import { stageScreenEl, stageScrollerEl } from '../lab/stageContext'
import { useForm } from '../forms/useForm'
import { phoneCN, required } from '../forms/validators'
import { createSaveController } from '../composables/useSaveFlow'

/* ---------------- 表单模型（页面持有，开关弹层不销毁） ---------------- */

const FIELD_ORDER = ['name', 'phone', 'city', 'code', 'note'] as const
type ShortKey = (typeof FIELD_ORDER)[number]

interface ShortFormData {
  name: string
  phone: string
  city: string
  code: string
  note: string
}

const INITIAL_FORM: ShortFormData = { name: '', phone: '', city: '', code: '', note: '' }

const FIELD_LABELS: Record<ShortKey, string> = {
  name: '姓名',
  phone: '手机号',
  city: '所在城市',
  code: '邀请码',
  note: '备注',
}

const CITY_OPTIONS = ['北京', '上海', '广州', '深圳', '杭州', '成都', '其他']

const formApi = useForm<ShortFormData>(
  INITIAL_FORM,
  {
    name: [required('请填写姓名')],
    phone: [required('请填写手机号'), phoneCN('手机号格式不正确，应为 11 位大陆手机号')],
    city: [required('请选择所在城市')],
  },
  [...FIELD_ORDER],
)

const { form, errors, errorKeys, isDirty, revision } = formApi

const errorItems = computed<ErrorItem[]>(() =>
  errorKeys.value.map((key) => ({
    key: String(key),
    label: FIELD_LABELS[key as ShortKey],
    message: errors[String(key)] ?? '填写有误',
  })),
)

/* ---------------- 弹层 / 视图状态 ---------------- */

const sheetRef = ref<InstanceType<typeof BottomSheet> | null>(null)
const sheetOpen = ref(false)
const confirmOpen = ref(false)
const sheetView = ref<'form' | 'success'>('form')
const footerMode = ref<'actions' | 'errors'>('actions')
const saving = ref(false)
const saveError = ref('')
const receiptId = ref('')

const saveController = createSaveController()
let submitToken = 0
const revisionAtSubmit = ref(0)

watch(
  () => lab.resetTick,
  () => resetDemo(),
)

// 错误全部改对后，底部自动从错误摘要切回操作区
watch(
  () => errorKeys.value.length,
  (count) => {
    if (count === 0 && footerMode.value === 'errors') footerMode.value = 'actions'
  },
)

function openSheet(): void {
  sheetOpen.value = true
}

/** BottomSheet 的 update:open 统一经过这里，以便脏表单先走确认层。 */
function handleSheetUpdate(next: boolean): void {
  if (!next) requestCloseSheet()
}

function requestCloseSheet(): void {
  if (sheetView.value === 'success') {
    sheetOpen.value = false
    return
  }
  if (isDirty.value) {
    confirmOpen.value = true
  } else {
    sheetOpen.value = false
  }
}

function onConfirmKeepDraft(): void {
  confirmOpen.value = false
  sheetOpen.value = false
}

function onSheetClosed(): void {
  // 离场动画结束后再复位内部视图，避免滑出过程中内容跳变
  sheetView.value = 'form'
  footerMode.value = 'actions'
  saveError.value = ''
}

function resetDemo(): void {
  saveController.invalidate()
  formApi.reset()
  sheetOpen.value = false
  confirmOpen.value = false
  sheetView.value = 'form'
  footerMode.value = 'actions'
  saving.value = false
  saveError.value = ''
  receiptId.value = ''
  submitToken += 1
  void nextTick(() => {
    if (stageScrollerEl.value) stageScrollerEl.value.scrollTop = 0
  })
}

function restartFromPage(): void {
  requestReset()
}

function nextFrame(): Promise<void> {
  return new Promise((resolve) => requestAnimationFrame(() => resolve()))
}

async function goToError(key: string): Promise<void> {
  footerMode.value = 'actions'
  await nextTick()
  await nextFrame()
  sheetRef.value?.revealTarget(`#sf-${key}`)
}

async function onSubmit(): Promise<void> {
  saveError.value = ''
  const result = formApi.validateAll()
  if (!result.ok) {
    footerMode.value = 'errors'
    return
  }
  footerMode.value = 'actions'
  saving.value = true
  const myToken = ++submitToken
  revisionAtSubmit.value = revision.value
  const useLate = lab.nextSaveLate
  lab.nextSaveLate = false

  const outcome = await saveController.save(
    { ...form },
    {
      scene: '短表单',
      late: useLate,
      checkSnapshotStale: () => revision.value !== revisionAtSubmit.value,
    },
  )

  if (myToken !== submitToken) {
    saving.value = false
    return
  }
  saving.value = false

  if (outcome.status === 'failed') {
    saveError.value = outcome.message ?? '保存失败，请重试'
    return
  }
  if (outcome.status === 'stale') return

  receiptId.value = outcome.receiptId ?? ''
  sheetView.value = 'success'
}

function finishSuccess(): void {
  sheetOpen.value = false
}
</script>

<template>
  <div class="demo-page">
    <section class="page-hero">
      <span class="eyebrow">示例一 · 短输入表单</span>
      <h1>活动快速登记</h1>
      <p>
        只有姓名、手机号、城市和一两行选填。打开弹层后焦点会落在姓名；请打开右侧“软键盘”或直接点击输入框，
        观察底部那颗“继续”键是否始终在键盘上方、可以点到。
      </p>
      <button id="open-short" type="button" class="btn btn--primary btn--lg btn--block" data-testid="open-short" @click="openSheet">
        打开底部弹层 · 快速登记
      </button>
    </section>

    <section class="page-card">
      <h2><span class="card-index">1</span>这个示例查什么</h2>
      <ul class="tip-list">
        <li>打开后焦点落到“姓名”输入框，背景页停止跟随滚动。</li>
        <li>模拟键盘弹起 / 转屏时，操作区“继续”键常驻键盘上方。</li>
        <li>手机号填错提交，底部切换为错误摘要，点错误可跳回该行修改。</li>
        <li>点右上角 ✕ 会先出现确认层；Esc 只关确认层并回到 ✕。</li>
      </ul>
    </section>

    <div class="scroll-marker">
      <p>
        先把本页向下滚动到这里，再从下方按钮打开弹层，<br />
        关闭后背景页会还原到这个滚动位置。
      </p>
      <button type="button" class="btn btn--ghost btn--sm" id="open-short-mid" @click="openSheet">
        在当前滚动位置打开弹层
      </button>
    </div>

    <section class="page-card">
      <h2><span class="card-index">2</span>复现失败与迟到回执</h2>
      <p>
        在右侧控制台打开“下一次保存失败”，填好表单提交，会看到失败横幅且内容保留；
        再打开“下一次迟到回执”，提交后立刻关闭弹层、重新打开并改动任意字段，
        约 6.5 秒后旧回执只会出现在回执日志里并提示“已忽略”，不会清空当前内容。
      </p>
      <button type="button" class="btn btn--ghost btn--block" data-testid="short-restart" @click="restartFromPage">
        ↺ 重新开始本示例
      </button>
    </section>

    <BottomSheet
      ref="sheetRef"
      :open="sheetOpen"
      title="活动快速登记"
      subtitle="几行短输入，约 20 秒完成 · 带 * 为必填"
      :max-width="440"
      :teleport-to="stageScreenEl"
      :keyboard-inset="effectiveKbHeight()"
      :lock-target="stageScrollerEl"
      initial-focus="#sf-name"
      @update:open="handleSheetUpdate"
      @closed="onSheetClosed"
    >
      <div v-if="sheetView === 'form'" class="sheet-form">
        <p class="sheet-form__intro">
          这是一个可复用的 BottomSheet：内容区独立滚动，操作区固定在面板底部，键盘占位通过
          <code>--kb-inset</code> 抬升面板。
        </p>

        <div v-if="saveError" class="save-banner save-banner--error" role="alert">
          <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
            <circle cx="12" cy="12" r="10" fill="currentColor" opacity="0.16" />
            <path d="M12 7v6m0 3v.2" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" />
          </svg>
          <div class="save-banner__body">
            <strong>保存失败</strong>
            {{ saveError }}
          </div>
          <button type="button" class="btn btn--danger" @click="onSubmit">重试</button>
        </div>

        <FieldItem id="sf-name" label="姓名" required :error="errors.name">
          <input
            id="sf-name"
            v-model="form.name"
            class="input"
            type="text"
            autocomplete="name"
            placeholder="例如：林小满"
            :aria-invalid="Boolean(errors.name)"
            :aria-describedby="errors.name ? 'sf-name-error' : undefined"
            @input="formApi.handleInput('name')"
            @blur="formApi.handleBlur('name')"
          />
        </FieldItem>

        <FieldItem id="sf-phone" label="手机号" required :error="errors.phone" help="用于接收活动确认短信，仅本次使用">
          <input
            id="sf-phone"
            v-model="form.phone"
            class="input"
            type="tel"
            inputmode="numeric"
            maxlength="11"
            autocomplete="tel"
            placeholder="11 位手机号"
            :aria-invalid="Boolean(errors.phone)"
            :aria-describedby="errors.phone ? 'sf-phone-error' : 'sf-phone-help'"
            @input="formApi.handleInput('phone')"
            @blur="formApi.handleBlur('phone')"
          />
        </FieldItem>

        <FieldItem id="sf-city" label="所在城市" required :error="errors.city">
          <select
            id="sf-city"
            v-model="form.city"
            class="select"
            :aria-invalid="Boolean(errors.city)"
            :aria-describedby="errors.city ? 'sf-city-error' : undefined"
            @change="formApi.handleInput('city')"
            @blur="formApi.handleBlur('city')"
          >
            <option value="" disabled>请选择城市</option>
            <option v-for="city in CITY_OPTIONS" :key="city" :value="city">{{ city }}</option>
          </select>
        </FieldItem>

        <FieldItem id="sf-code" label="邀请码" :help="form.code ? '已填写邀请码' : '没有可以留空'">
          <input
            id="sf-code"
            v-model="form.code"
            class="input"
            type="text"
            autocomplete="off"
            placeholder="选填，例如 GS2026"
            @input="formApi.handleInput('code')"
          />
        </FieldItem>

        <FieldItem id="sf-note" label="备注" help="想让我们提前知道的事，一两句话即可">
          <textarea
            id="sf-note"
            v-model="form.note"
            class="textarea"
            rows="2"
            placeholder="选填"
            @input="formApi.handleInput('note')"
          />
        </FieldItem>
      </div>

      <div v-else class="success-view">
        <div class="success-icon" aria-hidden="true">
          <svg viewBox="0 0 24 24" width="34" height="34">
            <path d="M20 6L9 17l-5-5" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" />
          </svg>
        </div>
        <h3>登记完成</h3>
        <p>这是模拟环境的成功回执，不会真正发送请求。</p>
        <span class="success-receipt">{{ receiptId }}</span>
        <button type="button" class="btn btn--primary" data-sheet-continue @click="finishSuccess">完成</button>
      </div>

      <template #footer>
        <ErrorSummary
          v-if="sheetView === 'form' && footerMode === 'errors' && errorItems.length > 0"
          :items="errorItems"
          @jump="goToError"
          @back="footerMode = 'actions'"
        />
        <div v-else class="sheet-actions">
          <button type="button" class="btn btn--ghost" data-testid="short-cancel" @click="requestCloseSheet">
            取消
          </button>
          <button
            type="button"
            class="btn btn--primary"
            data-sheet-continue
            :disabled="saving"
            @click="onSubmit"
          >
            <span v-if="saving" class="saving-spinner" aria-hidden="true" />
            {{ saving ? '保存中…' : saveError ? '重试提交' : '继续' }}
          </button>
        </div>
      </template>

      <template #layers>
        <ConfirmDialog
          v-model:open="confirmOpen"
          title="离开快速登记？"
          message="当前填写的内容会作为草稿保留在本页，重新打开弹层仍在；如需清空请使用顶部“重新开始”。"
          confirm-text="保留草稿并关闭"
          cancel-text="继续填写"
          @confirm="onConfirmKeepDraft"
        />
      </template>
    </BottomSheet>
  </div>
</template>

<style scoped>
.sheet-form code {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 11px;
  background: #eef2ff;
  border-radius: 5px;
  padding: 1px 5px;
  color: #1d4ed8;
}
</style>
