<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import BottomSheet from '../components/BottomSheet.vue'
import ConfirmDialog from '../components/ConfirmDialog.vue'
import FieldItem from '../components/FieldItem.vue'
import ErrorSummary, { type ErrorItem } from '../components/ErrorSummary.vue'
import { effectiveKbHeight, lab, requestReset } from '../lab/labStore'
import { stageScreenEl, stageScrollerEl } from '../lab/stageContext'
import { useForm } from '../forms/useForm'
import { emailFormat, minLength, phoneCN, required } from '../forms/validators'
import { createSaveController } from '../composables/useSaveFlow'

/* ---------------- 字段定义（顺序即错误摘要顺序） ---------------- */

const FIELD_ORDER = [
  'project',
  'contact',
  'phone',
  'email',
  'type',
  'budget',
  'deadline',
  'desc',
  'agree',
] as const

type LongKey = (typeof FIELD_ORDER)[number]

interface LongFormData {
  project: string
  contact: string
  phone: string
  email: string
  type: string
  budget: string
  deadline: string
  desc: string
  agree: boolean
}

const INITIAL_FORM: LongFormData = {
  project: '',
  contact: '',
  phone: '',
  email: '',
  type: '',
  budget: '',
  deadline: '',
  desc: '',
  agree: false,
}

const FIELD_LABELS: Record<LongKey, string> = {
  project: '项目名称',
  contact: '联系人姓名',
  phone: '联系手机',
  email: '联系邮箱',
  type: '需求类型',
  budget: '预算区间',
  deadline: '期望上线日期',
  desc: '项目描述',
  agree: '条款确认',
}

const TYPE_OPTIONS = ['品牌官网', '微信小程序', 'App', '管理后台', '电商系统', '其他']
const BUDGET_OPTIONS = ['5 万以下', '5–20 万', '20–50 万', '50 万以上']

const formApi = useForm<LongFormData>(
  INITIAL_FORM,
  {
    project: [
      required('请填写项目名称'),
      minLength(4, '项目名称至少 4 个字符，方便我们识别'),
    ],
    contact: [required('请填写联系人姓名')],
    phone: [required('请填写联系手机'), phoneCN('手机号格式不正确，应为 11 位大陆手机号')],
    email: [required('请填写联系邮箱'), emailFormat('邮箱格式不正确，例如 name@example.com')],
    type: [required('请选择需求类型')],
    budget: [required('请选择预算区间')],
    deadline: [required('请选择期望上线日期')],
    desc: [
      required('请用一段话描述项目需求'),
      minLength(10, '项目描述至少 10 个字：背景、目标用户和核心功能都可以写'),
    ],
    agree: [required('请先阅读并勾选同意服务条款')],
  },
  [...FIELD_ORDER],
)

const { form, errors, errorKeys, isDirty, revision } = formApi

const errorItems = computed<ErrorItem[]>(() =>
  errorKeys.value.map((key) => ({
    key: String(key),
    label: FIELD_LABELS[key as LongKey],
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

watch(
  () => errorKeys.value.length,
  (count) => {
    if (count === 0 && footerMode.value === 'errors') footerMode.value = 'actions'
  },
)

function openSheet(): void {
  sheetOpen.value = true
}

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
  sheetRef.value?.revealTarget(`#lf-${key}`)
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
      scene: '长表单',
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
    <section class="page-hero long-hero">
      <span class="eyebrow">示例二 · 长表单 · 9 个字段</span>
      <h1>项目需求登记</h1>
      <p>
        带着多行填写说明和 9 个必填项的长表单。提交时如果漏填，底部操作区会换成错误摘要；
        点第一条错误会自动跳到对应字段并露出焦点行。配合右侧键盘 / 转屏模拟，可以完整复现移动端改错链路。
      </p>
      <button id="open-long" type="button" class="btn btn--primary btn--lg btn--block" data-testid="open-long" @click="openSheet">
        打开底部弹层 · 填写需求
      </button>
    </section>

    <section class="page-card">
      <h2><span class="card-index">A</span>这份长表单包含什么</h2>
      <p>
        基础联系信息（项目名称、联系人、手机、邮箱）、需求分类与预算单选、期望上线日期，
        以及一段至少 10 个字的项目描述和服务条款确认。每个字段都带多行说明，错误会逐字段标注。
      </p>
      <ul class="tip-list">
        <li>打开后焦点落在第一个字段“项目名称”。</li>
        <li>表单内容区自己滚动，底部操作区与错误摘要始终在面板底部。</li>
        <li>键盘弹起或转屏后，当前焦点行自动保持可见。</li>
      </ul>
    </section>

    <div class="scroll-marker">
      <p>
        长页面也可以先滚动到这里，再在当前位置打开弹层；<br />
        关闭后背景页位置原样还原。
      </p>
      <button type="button" class="btn btn--ghost btn--sm" id="open-long-mid" @click="openSheet">
        在当前滚动位置打开弹层
      </button>
    </div>

    <section class="page-card">
      <h2><span class="card-index">B</span>建议的完整复现顺序</h2>
      <ol class="route-on-page">
        <li>直接点“填写需求”，不填任何内容就点底部“提交”，观察错误摘要与第一处错误跳转。</li>
        <li>按顺序补全字段；在手机号、邮箱、描述上故意填错，观察行内报错与摘要联动。</li>
        <li>打开右侧软键盘“半屏 460”并旋转一次，确认“提交”键仍可点、焦点行可见。</li>
        <li>武装“下一次保存失败”后提交，查看失败横幅与回执日志，点“重试”。</li>
        <li>武装“下一次迟到回执”后提交，立刻关闭弹层 → 重新打开 → 修改项目名称，等待 6.5 秒。</li>
        <li>看到“迟到回执已忽略”提示且内容未被清空后，点顶部“重新开始”逐项再来一遍。</li>
      </ol>
      <button type="button" class="btn btn--ghost btn--block" data-testid="long-restart" @click="restartFromPage">
        ↺ 重新开始本示例
      </button>
    </section>

    <section class="page-card">
      <h2><span class="card-index">C</span>为什么迟到回执清不掉内容</h2>
      <p>
        表单数据由示例页的响应式模型持有，弹层开关只是切换 <code>open</code>；保存层只负责模拟请求并返回回执，
        从不在回调里重置表单。每次提交带代次令牌，重新开始会使在途请求作废；迟到结果返回时还会比对表单修订号，
        快照已过期就只记录“已忽略”。
      </p>
    </section>

    <BottomSheet
      ref="sheetRef"
      :open="sheetOpen"
      title="项目需求登记"
      subtitle="带 * 为必填 · 信息仅用于需求评估，提交为本地模拟"
      :max-width="540"
      :teleport-to="stageScreenEl"
      :keyboard-inset="effectiveKbHeight()"
      :lock-target="stageScrollerEl"
      initial-focus="#lf-project"
      @update:open="handleSheetUpdate"
      @closed="onSheetClosed"
    >
      <div v-if="sheetView === 'form'" class="sheet-form">
        <p class="sheet-form__intro">
          长表单的滚动只发生在中间内容区；标题与底部操作区不随内容滚走。键盘占位变化时，焦点所在行会自动露出。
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

        <FieldItem id="lf-project" label="项目名称" required :error="errors.project" help="给项目起一个内部好识别的名字，至少 4 个字符">
          <input
            id="lf-project"
            v-model="form.project"
            class="input"
            type="text"
            placeholder="例如：会员预约小程序"
            :aria-invalid="Boolean(errors.project)"
            :aria-describedby="errors.project ? 'lf-project-error' : 'lf-project-help'"
            @input="formApi.handleInput('project')"
            @blur="formApi.handleBlur('project')"
          />
        </FieldItem>

        <FieldItem id="lf-contact" label="联系人姓名" required :error="errors.contact" help="我们会用这个名字和你确认需求细节">
          <input
            id="lf-contact"
            v-model="form.contact"
            class="input"
            type="text"
            autocomplete="name"
            placeholder="例如：王工"
            :aria-invalid="Boolean(errors.contact)"
            :aria-describedby="errors.contact ? 'lf-contact-error' : 'lf-contact-help'"
            @input="formApi.handleInput('contact')"
            @blur="formApi.handleBlur('contact')"
          />
        </FieldItem>

        <div class="field-row-2">
          <FieldItem id="lf-phone" label="联系手机" required :error="errors.phone">
            <input
              id="lf-phone"
              v-model="form.phone"
              class="input"
              type="tel"
              inputmode="numeric"
              maxlength="11"
              autocomplete="tel"
              placeholder="11 位手机号"
              :aria-invalid="Boolean(errors.phone)"
              :aria-describedby="errors.phone ? 'lf-phone-error' : undefined"
              @input="formApi.handleInput('phone')"
              @blur="formApi.handleBlur('phone')"
            />
          </FieldItem>

          <FieldItem id="lf-email" label="联系邮箱" required :error="errors.email">
            <input
              id="lf-email"
              v-model="form.email"
              class="input"
              type="email"
              autocomplete="email"
              placeholder="name@company.com"
              :aria-invalid="Boolean(errors.email)"
              :aria-describedby="errors.email ? 'lf-email-error' : undefined"
              @input="formApi.handleInput('email')"
              @blur="formApi.handleBlur('email')"
            />
          </FieldItem>
        </div>

        <FieldItem id="lf-type" label="需求类型" required :error="errors.type" help="选择最接近的一类，后续可以在沟通中调整">
          <select
            id="lf-type"
            v-model="form.type"
            class="select"
            :aria-invalid="Boolean(errors.type)"
            :aria-describedby="errors.type ? 'lf-type-error' : 'lf-type-help'"
            @change="formApi.handleInput('type')"
            @blur="formApi.handleBlur('type')"
          >
            <option value="" disabled>请选择需求类型</option>
            <option v-for="option in TYPE_OPTIONS" :key="option" :value="option">{{ option }}</option>
          </select>
        </FieldItem>

        <FieldItem id="lf-budget" label="预算区间" required :error="errors.budget" help="单选，用于匹配对应经验的团队与方案">
          <div id="lf-budget" class="radio-group" role="radiogroup" aria-label="预算区间">
            <label v-for="option in BUDGET_OPTIONS" :key="option" class="radio-chip">
              <input
                type="radio"
                name="lf-budget"
                :value="option"
                v-model="form.budget"
                :aria-invalid="Boolean(errors.budget)"
                @change="formApi.handleInput('budget')"
              />
              <span>{{ option }}</span>
            </label>
          </div>
        </FieldItem>

        <FieldItem id="lf-deadline" label="期望上线日期" required :error="errors.deadline" help="选择一个目标日期；我们会评估排期后与你确认">
          <input
            id="lf-deadline"
            v-model="form.deadline"
            class="input"
            type="date"
            :aria-invalid="Boolean(errors.deadline)"
            :aria-describedby="errors.deadline ? 'lf-deadline-error' : 'lf-deadline-help'"
            @change="formApi.handleInput('deadline')"
            @blur="formApi.handleBlur('deadline')"
          />
        </FieldItem>

        <FieldItem
          id="lf-desc"
          label="项目描述"
          required
          :error="errors.desc"
          help="多行说明：项目背景、目标用户、核心功能、有没有参考产品……至少 10 个字，写得越具体评估越准。"
        >
          <textarea
            id="lf-desc"
            v-model="form.desc"
            class="textarea"
            rows="5"
            placeholder="例如：我们是一家连锁健身工作室，想做一个会员预约小程序，支持按门店选课程、教练排班和微信支付……"
            :aria-invalid="Boolean(errors.desc)"
            :aria-describedby="errors.desc ? 'lf-desc-error' : 'lf-desc-help'"
            @input="formApi.handleInput('desc')"
            @blur="formApi.handleBlur('desc')"
          />
        </FieldItem>

        <div class="field" :class="{ 'field--error': Boolean(errors.agree) }">
          <label class="check-row" :class="{ 'check-row--invalid': Boolean(errors.agree) }">
            <input
              id="lf-agree"
              v-model="form.agree"
              type="checkbox"
              :aria-invalid="Boolean(errors.agree)"
              :aria-describedby="errors.agree ? 'lf-agree-error' : undefined"
              @change="formApi.handleInput('agree')"
            />
            <span class="check-row__text">
              我已阅读并同意 <b>《平台服务条款》</b> 与 <b>《隐私政策》</b>，允许顾问就本需求与我联系。
              <span class="field-req" aria-hidden="true">*</span>
            </span>
          </label>
          <p v-if="errors.agree" id="lf-agree-error" class="field-error" role="alert">
            <svg viewBox="0 0 24 24" width="13" height="13" aria-hidden="true">
              <circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="2" />
              <path d="M12 7.5v5m0 3v.2" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" />
            </svg>
            <span>{{ errors.agree }}</span>
          </p>
        </div>
      </div>

      <div v-else class="success-view">
        <div class="success-icon" aria-hidden="true">
          <svg viewBox="0 0 24 24" width="34" height="34">
            <path d="M20 6L9 17l-5-5" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" />
          </svg>
        </div>
        <h3>需求已提交</h3>
        <p>模拟保存成功，顾问会在 1 个工作日内联系 {{ form.contact || '你' }}。</p>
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
          <button type="button" class="btn btn--ghost" data-testid="long-cancel" @click="requestCloseSheet">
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
            {{ saving ? '提交中…' : saveError ? '重试提交' : '提交需求' }}
          </button>
        </div>
      </template>

      <template #layers>
        <ConfirmDialog
          v-model:open="confirmOpen"
          title="离开需求登记？"
          message="已填写的内容会作为草稿保留在本页，关掉再打开仍然在；只有顶部“重新开始”会清空全部内容。"
          confirm-text="保留草稿并关闭"
          cancel-text="继续填写"
          @confirm="onConfirmKeepDraft"
        />
      </template>
    </BottomSheet>
  </div>
</template>

<style scoped>
.long-hero {
  background:
    radial-gradient(420px 180px at 100% 0%, rgba(255, 255, 255, 0.22), transparent 60%),
    linear-gradient(135deg, #4f46e5 0%, #7c3aed 100%);
  box-shadow: 0 16px 36px rgba(79, 70, 229, 0.3);
}

.long-hero .btn--primary {
  color: #4338ca;
}

.field-row-2 {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 14px;
}

.route-on-page {
  margin: 0 0 14px;
  padding-left: 20px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  font-size: 13px;
  line-height: 1.7;
  color: var(--ink-600);
}

.demo-page code {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 11.5px;
  background: #f2f4f7;
  border: 1px solid #e4e7ec;
  border-radius: 6px;
  padding: 1px 6px;
  color: #1d4ed8;
}

.check-row--invalid {
  border-color: #f04438;
  background: #fffafa;
}

@media (max-width: 480px) {
  .field-row-2 {
    grid-template-columns: 1fr;
  }
}
</style>
