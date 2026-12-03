<script setup lang="ts">
/**
 * 示例表单二：分两步的展板介绍表（Vue 3 + TS 演示载体）。
 *
 * 对应需求：
 *  1. 两步 + 折叠区 + 可增减图注栏；摘要逐条列出并标明「图注 N」；
 *  2. 图注以 uid 为稳定身份，交换顺序 / 删除后摘要仍定位到眼下字段；
 *  3. 选「长条通栏」才出现必填的通栏标语；DPI 同时读取第 1 步板宽与
 *     第 2 步图片像素宽，上一步改动会实时刷新其他步骤的待修正信息；
 *  4. 编号查重与逐条图注校对是带延迟的本地模拟，旧结果由控制器代次守卫丢弃；
 *  5. 字段旁「修好了，去下一项」+ 摘要工具栏 + 焦点管理，支持纯键盘演练。
 */
import { nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import CollapsePanel from '../components/CollapsePanel.vue'
import ErrorSummary from '../error-nav/ErrorSummary.vue'
import FieldError from '../error-nav/FieldError.vue'
import NextIssueButton from '../error-nav/NextIssueButton.vue'
import { createErrorHub, FormErrorController, fieldDomId } from '../error-nav'
import {
  buildWizardAsyncTasks,
  computeDpi,
  createCaptionUid,
  createWizardDemoState,
  createWizardEmptyState,
  LAYOUT_OPTIONS,
  layoutOption,
  WIZARD_KEYS as K,
  validateWizard,
  type LayoutValue,
  type WizardState,
} from './wizardForm'

type TextFieldKey =
  | 'title'
  | 'boardCode'
  | 'boardWidthCm'
  | 'boardHeightCm'
  | 'imageName'
  | 'imageWidthPx'
  | 'imageHeightPx'
  | 'bannerSlogan'

const rootRef = ref<HTMLElement | null>(null)
const successTitleRef = ref<HTMLElement | null>(null)

/** 1 = 展板与版面；2 = 内容与素材 */
const step = ref<1 | 2>(1)
/** 两个折叠区默认收起 —— 错误正藏在里面 */
const imagesOpen = ref(false)
const extrasOpen = ref(false)

const hub = createErrorHub()
const form = reactive<WizardState>(createWizardDemoState())

const controller = new FormErrorController<WizardState>({
  hub,
  getState: () => form,
  validate: validateWizard,
  buildAsyncTasks: buildWizardAsyncTasks,
  rerunDebounceMs: 350,
})

onMounted(() => hub.attachRoot(rootRef.value))

// 摘要定位到某条问题时：先切步骤，再由锚点 reveal 展开对应折叠区
hub.setStepNavigator(async (issue) => {
  if (issue.step && issue.step !== step.value) {
    step.value = issue.step as 1 | 2
    await nextTick()
  }
})

const revealImages = async (): Promise<void> => {
  imagesOpen.value = true
  await nextTick()
}
const revealExtras = async (): Promise<void> => {
  extrasOpen.value = true
  await nextTick()
}

// 静态字段锚点：告诉 hub 这些 key 藏在哪个折叠区
hub.registerAnchor({ key: K.bannerSlogan, step: 2, reveal: revealExtras })
hub.registerAnchor({ key: K.imageName, step: 2, reveal: revealImages })
hub.registerAnchor({ key: K.imageWidth, step: 2, reveal: revealImages })
hub.registerAnchor({ key: K.imageHeight, step: 2, reveal: revealImages })

// 图注锚点随列表动态注册；key 绑 uid，重排不影响
const captionUnreg = new Map<string, () => void>()
function syncCaptionAnchors(): void {
  const liveKeys = new Set(form.captions.map((c) => K.captionText(c.uid)))
  for (const [key, unregister] of captionUnreg) {
    if (!liveKeys.has(key)) {
      unregister()
      captionUnreg.delete(key)
    }
  }
  for (const cap of form.captions) {
    const key = K.captionText(cap.uid)
    if (!captionUnreg.has(key)) {
      captionUnreg.set(
        key,
        hub.registerAnchor({ key, step: 2, reveal: revealImages }),
      )
    }
  }
}
syncCaptionAnchors()
onBeforeUnmount(() => {
  captionUnreg.forEach((unregister) => unregister())
  hub.setStepNavigator(null)
})

watch(
  () => controller.success.value,
  (ok) => {
    if (ok) void nextTick(() => successTitleRef.value?.focus())
  },
)

// —— 输入事件：先写模型，再通知控制器做实时联动 ——
function onTextField(field: TextFieldKey, errorKey: string, e: Event): void {
  form[field] = (e.target as HTMLInputElement).value
  controller.notifyChange(errorKey)
}

function onLayoutChange(value: LayoutValue): void {
  form.layout = value
  // 版面变化会改变条件必填项与 DPI 门槛，立即重算其他步骤的待修正信息
  controller.notifyChange(K.layout)
}

function onCaptionInput(uid: string, e: Event): void {
  const cap = form.captions.find((c) => c.uid === uid)
  if (!cap) return
  cap.text = (e.target as HTMLInputElement).value
  controller.notifyChange(K.captionText(uid))
}

// —— 图注栏操作 ——
function addCaption(): void {
  const uid = createCaptionUid()
  form.captions.push({ uid, text: '' })
  syncCaptionAnchors()
  controller.notifyStructureChange()
  void nextTick(() => {
    rootRef.value
      ?.querySelector<HTMLInputElement>(`[data-field-key="${K.captionText(uid)}"]`)
      ?.focus()
  })
}

function removeCaption(uid: string): void {
  const index = form.captions.findIndex((c) => c.uid === uid)
  if (index === -1) return
  form.captions.splice(index, 1)
  syncCaptionAnchors()
  controller.notifyStructureChange()
}

function moveCaption(uid: string, direction: -1 | 1): void {
  const index = form.captions.findIndex((c) => c.uid === uid)
  const target = index + direction
  if (index === -1 || target < 0 || target >= form.captions.length) return
  const [item] = form.captions.splice(index, 1)
  form.captions.splice(target, 0, item)
  // 顺序变了：序号类文案重新派生；uid 身份不变，锚点无需重建
  controller.notifyStructureChange()
}

function goStep(target: 1 | 2): void {
  step.value = target
  void nextTick(() => {
    const heading = rootRef.value?.querySelector<HTMLElement>(`[data-step-heading="${target}"]`)
    heading?.focus()
  })
}

async function onSubmit(): Promise<void> {
  await controller.submit()
}

function loadDemoDraft(): void {
  controller.reset()
  Object.assign(form, createWizardDemoState())
  step.value = 1
  imagesOpen.value = false
  extrasOpen.value = false
  syncCaptionAnchors()
}

function loadEmptyForm(): void {
  controller.reset()
  Object.assign(form, createWizardEmptyState())
  step.value = 1
  imagesOpen.value = false
  extrasOpen.value = false
  syncCaptionAnchors()
}

function ariaAttrs(fieldKey: string): Record<string, string | undefined> {
  const invalid = hub.isFieldInvalid(fieldKey)
  return {
    'aria-invalid': invalid ? 'true' : undefined,
    'aria-describedby': invalid ? fieldDomId(fieldKey) : undefined,
  }
}

/** 双数值联算的实时读数 */
const liveDpi = (): number | null =>
  computeDpi(Number(form.imageWidthPx), Number(form.boardWidthCm))
const activeLayout = (): ReturnType<typeof layoutOption> => layoutOption(form.layout)
</script>

<template>
  <div class="form-page">
    <header class="form-page__header">
      <p class="eyebrow">示例表单 B · 分两步 / 折叠区 / 动态图注</p>
      <h1>学院展板介绍 · 多页提交表</h1>
      <p class="form-page__desc">
        第 1 步选版面、填尺寸与编号；第 2 步上传素材并维护可增减、可排序的图注。
        错误可能藏在折叠区或另一一步——摘要会把它们集中列出，点击即自动归位。
      </p>
    </header>

    <ErrorSummary :hub="hub" noun="项" />

    <div class="demo-toolbar">
      <span class="demo-toolbar__note">
        <span class="dot dot--warn" aria-hidden="true"></span>
        示例草稿预置 5 类问题：标题过短、编号被占用、通栏标语缺失（折叠）、
        图片 DPI 不足（跨两步联算）、图注 2 为空 / 图注 3 含占位词。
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
        两步表单提交成功：全部同步规则与延迟检查通过
      </h2>
      <p>步骤条件项、跨数值 DPI 联算、图注校对与编号查重均未发现问题。</p>
      <button type="button" class="btn btn--primary" @click="loadDemoDraft">
        恢复问题草稿，再演练一次
      </button>
    </div>

    <form ref="rootRef" class="form-card" novalidate @submit.prevent="onSubmit">
      <nav class="steps" aria-label="表单步骤">
        <ol>
          <li :class="{ 'is-current': step === 1 }">
            <button
              type="button"
              class="steps__item"
              :aria-current="step === 1 ? 'step' : undefined"
              @click="goStep(1)"
            >
              <span class="steps__no" aria-hidden="true">1</span>
              <span>展板与版面</span>
            </button>
          </li>
          <li :class="{ 'is-current': step === 2 }">
            <button
              type="button"
              class="steps__item"
              :aria-current="step === 2 ? 'step' : undefined"
              @click="goStep(2)"
            >
              <span class="steps__no" aria-hidden="true">2</span>
              <span>内容与素材</span>
            </button>
          </li>
        </ol>
      </nav>

      <!-- ============ 第 1 步 ============ -->
      <section v-if="step === 1" class="step-panel" aria-labelledby="wizard-step1-heading">
        <h2
          id="wizard-step1-heading"
          data-step-heading="1"
          tabindex="-1"
          class="step-panel__title"
        >
          第 1 步 · 展板与版面
        </h2>

        <div class="field">
          <label class="field__label" for="wz-title">
            展板标题 <span class="req" aria-hidden="true">*</span>
          </label>
          <input
            id="wz-title"
            class="input"
            type="text"
            data-field-key="wizard.title"
            :value="form.title"
            placeholder="至少 6 个字符，例如：智能学院十年成果展"
            @input="onTextField('title', K.title, $event)"
            v-bind="ariaAttrs(K.title)"
          />
          <FieldError :hub="hub" :field-key="K.title" />
          <NextIssueButton :hub="hub" :field-key="K.title" />
        </div>

        <div class="field">
          <label class="field__label" for="wz-code">
            展板编号 <span class="req" aria-hidden="true">*</span>
            <span class="field__hint">提交后模拟服务查重（约 1 秒延迟）</span>
          </label>
          <input
            id="wz-code"
            class="input input--code"
            type="text"
            data-field-key="wizard.boardCode"
            :value="form.boardCode"
            placeholder="ZB-1024"
            spellcheck="false"
            @input="onTextField('boardCode', K.boardCode, $event)"
            v-bind="ariaAttrs(K.boardCode)"
          />
          <FieldError :hub="hub" :field-key="K.boardCode" />
          <NextIssueButton :hub="hub" :field-key="K.boardCode" />
        </div>

        <fieldset class="field layout-field">
          <legend class="field__label">
            选择版面 <span class="req" aria-hidden="true">*</span>
            <span class="field__hint">选「长条通栏」后，第 2 步会出现必填的通栏标语</span>
          </legend>
          <div class="layout-cards" role="radiogroup" aria-label="版面类型">
            <label
              v-for="opt in LAYOUT_OPTIONS"
              :key="opt.value"
              class="layout-card"
              :class="{ 'is-selected': form.layout === opt.value }"
            >
              <input
                class="layout-card__radio"
                type="radio"
                name="wizard-layout"
                :value="opt.value"
                :checked="form.layout === opt.value"
                data-field-key="wizard.layout"
                @change="onLayoutChange(opt.value)"
                v-bind="ariaAttrs(K.layout)"
              />
              <span class="layout-card__body">
                <span class="layout-card__label">{{ opt.label }}</span>
                <span class="layout-card__desc">{{ opt.desc }} · 建议 ≥ {{ opt.minDpi }} DPI</span>
                <span v-if="opt.requiresSlogan" class="layout-card__tag">含必填通栏标语</span>
              </span>
            </label>
          </div>
          <FieldError :hub="hub" :field-key="K.layout" />
          <NextIssueButton :hub="hub" :field-key="K.layout" />
        </fieldset>

        <div class="field-grid field-grid--2">
          <div class="field">
            <label class="field__label" for="wz-width">
              展板宽度（cm） <span class="req" aria-hidden="true">*</span>
            </label>
            <input
              id="wz-width"
              class="input"
              type="number"
              min="20"
              max="400"
              step="1"
              inputmode="decimal"
              data-field-key="wizard.boardWidthCm"
              :value="form.boardWidthCm"
              @input="onTextField('boardWidthCm', K.boardWidth, $event)"
              v-bind="ariaAttrs(K.boardWidth)"
            />
            <FieldError :hub="hub" :field-key="K.boardWidth" />
            <NextIssueButton :hub="hub" :field-key="K.boardWidth" />
          </div>
          <div class="field">
            <label class="field__label" for="wz-height">
              展板高度（cm） <span class="req" aria-hidden="true">*</span>
            </label>
            <input
              id="wz-height"
              class="input"
              type="number"
              min="20"
              max="400"
              step="1"
              inputmode="decimal"
              data-field-key="wizard.boardHeightCm"
              :value="form.boardHeightCm"
              @input="onTextField('boardHeightCm', K.boardHeight, $event)"
              v-bind="ariaAttrs(K.boardHeight)"
            />
            <FieldError :hub="hub" :field-key="K.boardHeight" />
            <NextIssueButton :hub="hub" :field-key="K.boardHeight" />
          </div>
        </div>

        <div class="form-actions">
          <button type="button" class="btn btn--primary btn--large" @click="goStep(2)">
            下一步：填写内容与素材 →
          </button>
        </div>
      </section>

      <!-- ============ 第 2 步 ============ -->
      <section v-else class="step-panel" aria-labelledby="wizard-step2-heading">
        <h2
          id="wizard-step2-heading"
          data-step-heading="2"
          tabindex="-1"
          class="step-panel__title"
        >
          第 2 步 · 内容与素材
        </h2>

        <CollapsePanel
          v-model:open="imagesOpen"
          panel-id="wizard-images-panel"
          title="图片素材与图注"
          :meta="`${form.captions.length} 条图注`"
        >
          <div class="field">
            <label class="field__label" for="wz-image-name">
              主图文件名 <span class="req" aria-hidden="true">*</span>
            </label>
            <input
              id="wz-image-name"
              class="input"
              type="text"
              data-field-key="wizard.imageName"
              :value="form.imageName"
              placeholder="campus-gate.jpg"
              @input="onTextField('imageName', K.imageName, $event)"
              v-bind="ariaAttrs(K.imageName)"
            />
            <FieldError :hub="hub" :field-key="K.imageName" />
            <NextIssueButton :hub="hub" :field-key="K.imageName" />
          </div>

          <div class="field-grid field-grid--2">
            <div class="field">
              <label class="field__label" for="wz-image-width">
                主图宽度（px） <span class="req" aria-hidden="true">*</span>
              </label>
              <input
                id="wz-image-width"
                class="input"
                type="number"
                min="1"
                step="1"
                data-field-key="wizard.imageWidthPx"
                :value="form.imageWidthPx"
                @input="onTextField('imageWidthPx', K.imageWidth, $event)"
                v-bind="ariaAttrs(K.imageWidth)"
              />
              <p class="cross-readout" :class="{ 'is-bad': hub.isFieldInvalid(K.imageWidth) }">
                跨两项联算：{{ form.imageWidthPx || '?' }} px ÷ 板宽 {{ form.boardWidthCm || '?' }} cm
                ≈ {{ liveDpi() === null ? '—' : Math.round(liveDpi() as number) }} DPI
                <template v-if="activeLayout()">
                  ，{{ activeLayout()?.label }}门槛 {{ activeLayout()?.minDpi }} DPI
                </template>
              </p>
              <FieldError :hub="hub" :field-key="K.imageWidth" />
              <NextIssueButton :hub="hub" :field-key="K.imageWidth" />
            </div>
            <div class="field">
              <label class="field__label" for="wz-image-height">
                主图高度（px） <span class="req" aria-hidden="true">*</span>
              </label>
              <input
                id="wz-image-height"
                class="input"
                type="number"
                min="1"
                step="1"
                data-field-key="wizard.imageHeightPx"
                :value="form.imageHeightPx"
                @input="onTextField('imageHeightPx', K.imageHeight, $event)"
                v-bind="ariaAttrs(K.imageHeight)"
              />
              <FieldError :hub="hub" :field-key="K.imageHeight" />
              <NextIssueButton :hub="hub" :field-key="K.imageHeight" />
            </div>
          </div>

          <div class="captions">
            <div class="captions__head">
              <h4 class="captions__title">图注栏（可增减、可排序）</h4>
              <p class="captions__tip">
                每条图注有稳定身份；交换顺序或删除后，摘要仍按身份定位到这一条。
              </p>
            </div>

            <ul class="caption-list">
              <li
                v-for="(cap, index) in form.captions"
                :key="cap.uid"
                class="caption-row"
              >
                <div class="caption-row__main">
                  <label class="field__label" :for="`cap-text-${cap.uid}`">
                    图注 {{ index + 1 }} 文字 <span class="req" aria-hidden="true">*</span>
                    <span class="caption-uid">稳定编号 {{ cap.uid }}</span>
                  </label>
                  <input
                    :id="`cap-text-${cap.uid}`"
                    class="input"
                    type="text"
                    :data-field-key="K.captionText(cap.uid)"
                    :value="cap.text"
                    :placeholder="`为图注 ${index + 1} 写一句完整说明`"
                    @input="onCaptionInput(cap.uid, $event)"
                    v-bind="ariaAttrs(K.captionText(cap.uid))"
                  />
                  <FieldError :hub="hub" :field-key="K.captionText(cap.uid)" />
                  <NextIssueButton :hub="hub" :field-key="K.captionText(cap.uid)" />
                </div>
                <div class="caption-row__ops" role="group" :aria-label="`图注 ${index + 1} 排序与删除`">
                  <button
                    type="button"
                    class="icon-btn"
                    :aria-label="`上移图注 ${index + 1}`"
                    :disabled="index === 0"
                    @click="moveCaption(cap.uid, -1)"
                  >↑</button>
                  <button
                    type="button"
                    class="icon-btn"
                    :aria-label="`下移图注 ${index + 1}`"
                    :disabled="index === form.captions.length - 1"
                    @click="moveCaption(cap.uid, 1)"
                  >↓</button>
                  <button
                    type="button"
                    class="icon-btn icon-btn--danger"
                    :aria-label="`删除图注 ${index + 1}`"
                    @click="removeCaption(cap.uid)"
                  >删除</button>
                </div>
              </li>
            </ul>

            <button type="button" class="btn btn--ghost btn--small captions__add" @click="addCaption">
              ＋ 添加一条图注
            </button>
          </div>
        </CollapsePanel>

        <CollapsePanel
          v-model:open="extrasOpen"
          panel-id="wizard-extras-panel"
          title="版面附加设置"
          meta="条件必填项"
        >
          <div v-if="form.layout === 'banner'" class="field">
            <label class="field__label" for="wz-slogan">
              通栏主标语 <span class="req" aria-hidden="true">*</span>
              <span class="field__hint">仅「长条通栏」版面需要，提交时必填</span>
            </label>
            <input
              id="wz-slogan"
              class="input"
              type="text"
              data-field-key="wizard.bannerSlogan"
              :value="form.bannerSlogan"
              placeholder="例如：明德笃学，智创未来"
              @input="onTextField('bannerSlogan', K.bannerSlogan, $event)"
              v-bind="ariaAttrs(K.bannerSlogan)"
            />
            <FieldError :hub="hub" :field-key="K.bannerSlogan" />
            <NextIssueButton :hub="hub" :field-key="K.bannerSlogan" />
          </div>
          <p v-else class="collapse-placeholder">
            当前版面为「{{ activeLayout()?.label ?? '未选择' }}」，不需要通栏标语。
            回到第 1 步选择「长条通栏」后，这里会出现必填的通栏主标语。
          </p>
        </CollapsePanel>

        <div class="form-actions form-actions--between">
          <button type="button" class="btn btn--ghost" @click="goStep(1)">← 上一步</button>
          <button type="submit" class="btn btn--primary btn--large">提交演练</button>
        </div>
      </section>
    </form>
  </div>
</template>
