<script setup lang="ts">
/**
 * DecimalInput —— 可直接放进普通 <form> 的小数录入控件。
 *
 * 设计约定:
 * - v-model 对外只暴露「规范化点号字符串 | null」, 两种 locale 的表单提交值格式一致
 * - 内部维护草稿文本 draft, 编辑中的负号/分隔符/末尾零原样保留, 不做即时格式化
 * - 失焦: 完整数值 -> 规范分组展示; 不完整/非法 -> 保留草稿并给出区分提示
 * - 聚焦: 回到不带分组的可编辑文本, 光标落在原数字附近
 * - 粘贴出现两种解释时弹出歧义选择, 期间输入框始终显示录入原文
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import {
  COMMA_LOCALE,
  DOT_LOCALE,
  type LocaleProfile,
} from '../number-engine/locales'
import {
  applyStep,
  formatCanonical,
  formatEditable,
  formatForSubmit,
  parseInput,
  validate,
  valueFromNormalized,
  type AmbiguousInterpretation,
  type DecimalValue,
  type NumberConfig,
  type ParseOutcome,
  type ValidationCode,
} from '../number-engine'
import type { InputStatePayload } from './types'

const props = withDefaults(
  defineProps<{
    modelValue: string | null
    /** 'dot' | 'comma', 也可直接传 LocaleProfile */
    locale?: 'dot' | 'comma' | LocaleProfile
    precision?: number
    min?: string | null
    max?: string | null
    step?: string | null
    label?: string
    name?: string
    disabled?: boolean
    placeholder?: string
  }>(),
  {
    locale: 'dot',
    precision: 2,
    min: null,
    max: null,
    step: null,
    label: '',
    name: '',
    disabled: false,
    placeholder: '',
  },
)

const emit = defineEmits<{
  'update:modelValue': [value: string | null]
  /** 校验态变化, 父表单可据此禁用提交 */
  state: [payload: InputStatePayload]
}>()

const inputEl = ref<HTMLInputElement | null>(null)
const rootEl = ref<HTMLElement | null>(null)

/** 输入框里实际显示的文本(草稿) */
const draft = ref('')
const focused = ref(false)
/** IME 组词中: 不解析、不打断 */
const composing = ref(false)
const parseState = shallowRef<ParseOutcome>({ kind: 'empty' })
const validationMsg = ref('')
const validationCode = ref<ValidationCode>('ok')
/** 歧义弹层 */
const ambiguity = ref<{ raw: string; interpretations: AmbiguousInterpretation[] } | null>(null)
/** 最近一次确认过的完整值, 聚焦/失焦和步进围绕它工作 */
const committed = shallowRef<DecimalValue | null>(null)
/** 重置基线: 表单 reset 时回到这里 */
let initialValue: string | null = props.modelValue
/**
 * 最近一次向外发出的值。不能用 props.modelValue 去重: 同步连按方向键时,
 * 多次 emit 还没回流到 props, 基于旧 props 比较会把本应发出的更新吞掉。
 */
let lastEmitted: string | null = props.modelValue

const localeProfile = computed<LocaleProfile>(() =>
  typeof props.locale === 'string'
    ? props.locale === 'comma'
      ? COMMA_LOCALE
      : DOT_LOCALE
    : props.locale,
)

const numberConfig = computed<NumberConfig>(() => ({
  precision: props.precision,
  min: props.min,
  max: props.max,
  step: props.step,
}))

const statusCode = computed<InputStatePayload['code']>(() => {
  if (ambiguity.value) return 'ambiguous'
  return parseState.value.kind === 'complete'
    ? validationCode.value
    : parseState.value.kind
})

const statusMessage = computed(() => {
  if (ambiguity.value) return `“${ambiguity.value.raw}” 有两种数字解释, 请选择`
  if (parseState.value.kind === 'incomplete') return `录入中: ${parseState.value.reason}`
  if (parseState.value.kind === 'invalid') return parseState.value.reason
  if (parseState.value.kind === 'ambiguous') return '存在歧义解释'
  if (parseState.value.kind === 'complete' && validationMsg.value) return validationMsg.value
  return ''
})

const isValid = computed(
  () => !ambiguity.value && parseState.value.kind === 'complete' && validationCode.value === 'ok',
)

// ---------------------------------------------------------------------------
// 核心: 按当前草稿重新解析 + 校验 + 同步 v-model
// ---------------------------------------------------------------------------

function reparse(emitChange = true, source: 'type' | 'paste' = 'type'): void {
  if (composing.value) return
  const outcome = parseInput(draft.value, localeProfile.value, source)
  parseState.value = outcome

  if (outcome.kind === 'ambiguous') {
    ambiguity.value = { raw: outcome.raw, interpretations: outcome.interpretations }
    committed.value = null
    validationCode.value = 'ok'
    validationMsg.value = ''
    if (emitChange) emitChangeValue(null)
    emitState()
    return
  }
  ambiguity.value = null

  if (outcome.kind === 'complete') {
    committed.value = outcome.value
    const result = validate(outcome.value, numberConfig.value)
    validationCode.value = result.code
    validationMsg.value = result.message
    if (emitChange) emitChangeValue(formatForSubmit(outcome.value))
  } else {
    committed.value = null
    validationCode.value = 'ok'
    validationMsg.value = ''
    if (emitChange) emitChangeValue(null)
  }
  emitState()
}

function emitChangeValue(value: string | null): void {
  if (value !== lastEmitted) {
    lastEmitted = value
    emit('update:modelValue', value)
  }
}

function emitState(): void {
  emit('state', {
    name: props.name,
    code: statusCode.value,
    message: statusMessage.value,
    valid: isValid.value,
  })
}

// ---------------------------------------------------------------------------
// 显示同步: 失焦规范态 / 聚焦编辑态
// ---------------------------------------------------------------------------

function renderCommitted(): string {
  if (!committed.value) return ''
  return focused.value
    ? formatEditable(committed.value, localeProfile.value)
    : formatCanonical(committed.value, localeProfile.value)
}

/** 外部 v-model 变化(含表单重置/初始赋值)时同步内部状态 */
function syncFromModel(): void {
  initialValue = props.modelValue
  lastEmitted = props.modelValue
  if (props.modelValue === null || props.modelValue === '') {
    committed.value = null
    if (!focused.value) draft.value = ''
    parseState.value = { kind: 'empty' }
    ambiguity.value = null
    validationCode.value = 'ok'
    validationMsg.value = ''
    emitState()
    return
  }
  const parsed = valueFromNormalized(props.modelValue)
  if (!parsed) {
    committed.value = null
    draft.value = props.modelValue
    parseState.value = { kind: 'invalid', reason: '外部值不是规范数值' }
    emitState()
    return
  }
  committed.value = parsed
  const result = validate(parsed, numberConfig.value)
  validationCode.value = result.code
  validationMsg.value = result.message
  parseState.value = { kind: 'complete', value: parsed, groupCount: 0 }
  ambiguity.value = null
  if (!focused.value) draft.value = renderCommitted()
  emitState()
}

watch(
  () => props.modelValue,
  (next, prev) => {
    if (next === prev) return
    syncFromModel()
  },
)

watch(localeProfile, () => {
  // 临时换显示习惯: 已确认的值重绘展示; 录入中的草稿按新习惯重新解析, 不动数值
  if (committed.value) {
    draft.value = renderCommitted()
  } else if (draft.value) {
    reparse(true)
  }
})

watch(numberConfig, () => reparse(true), { deep: true })

// ---------------------------------------------------------------------------
// DOM 事件
// ---------------------------------------------------------------------------

function onInput(event: Event): void {
  const target = event.target as HTMLInputElement
  draft.value = target.value
  reparse(true)
}

function onCompositionStart(): void {
  composing.value = true
}

function onCompositionEnd(): void {
  composing.value = false
  reparse(true)
}

function onFocus(): void {
  focused.value = true
  if (committed.value) {
    draft.value = formatEditable(committed.value, localeProfile.value)
  }
  nextTick(() => {
    // 光标放到末尾, 也就是「原来的数字附近」, 录入人可直接继续敲
    inputEl.value?.setSelectionRange(draft.value.length, draft.value.length)
  })
}

function onBlur(): void {
  focused.value = false
  if (committed.value) {
    draft.value = formatCanonical(committed.value, localeProfile.value)
  }
  // 不完整 / 非法 / 歧义: 草稿原样保留, 提示继续可见
  emitState()
}

function onPaste(event: ClipboardEvent): void {
  const text = event.clipboardData?.getData('text/plain')
  if (!text) return
  // 先让浏览器把文本放进输入框, 再走统一解析; 解析出歧义时弹层接管
  event.preventDefault()
  const target = inputEl.value
  if (!target) return
  const start = target.selectionStart ?? draft.value.length
  const end = target.selectionEnd ?? draft.value.length
  draft.value = draft.value.slice(0, start) + text + draft.value.slice(end)
  target.value = draft.value
  reparse(true, 'paste')
  nextTick(() => target.setSelectionRange(start + text.length, start + text.length))
}

function onKeydown(event: KeyboardEvent): void {
  if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
    event.preventDefault()
    stepOnce(event.key === 'ArrowUp' ? 1 : -1)
  } else if (event.key === 'Escape' && ambiguity.value) {
    ambiguity.value = null
    emitState()
  }
}

function stepOnce(direction: 1 | -1): void {
  const base = committed.value ?? ({ digits: '0', negative: false } satisfies DecimalValue)
  const next = applyStep(base, numberConfig.value, direction)
  committed.value = next
  draft.value = formatEditable(next, localeProfile.value)
  parseState.value = { kind: 'complete', value: next, groupCount: 0 }
  ambiguity.value = null
  const result = validate(next, numberConfig.value)
  validationCode.value = result.code
  validationMsg.value = result.message
  emitChangeValue(formatForSubmit(next))
  emitState()
  nextTick(() => {
    // 草稿已更新, Vue 会把 value 同步到 DOM; 这里只把光标收到末尾
    inputEl.value?.setSelectionRange(draft.value.length, draft.value.length)
  })
}

function chooseInterpretation(index: number): void {
  const choice = ambiguity.value?.interpretations[index]
  if (!choice) return
  committed.value = choice.value
  draft.value = choice.canonicalText
  ambiguity.value = null
  parseState.value = { kind: 'complete', value: choice.value, groupCount: 0 }
  const result = validate(choice.value, numberConfig.value)
  validationCode.value = result.code
  validationMsg.value = result.message
  emitChangeValue(formatForSubmit(choice.value))
  emitState()
  nextTick(() => inputEl.value?.focus())
}

function dismissAmbiguity(): void {
  // 放弃选择: 原文保留, 录入人自己改
  ambiguity.value = null
  emitState()
  nextTick(() => inputEl.value?.focus())
}

// ---------------------------------------------------------------------------
// 表单 reset: 浏览器 reset 不会触发 v-model 回写, 需要手动恢复草稿与提示
// ---------------------------------------------------------------------------

function onFormReset(): void {
  ambiguity.value = null
  committed.value = null
  validationCode.value = 'ok'
  validationMsg.value = ''
  draft.value = ''
  parseState.value = { kind: 'empty' }
  if (initialValue !== null && initialValue !== '') {
    const parsed = valueFromNormalized(initialValue)
    if (parsed) {
      committed.value = parsed
      const result = validate(parsed, numberConfig.value)
      validationCode.value = result.code
      validationMsg.value = result.message
      parseState.value = { kind: 'complete', value: parsed, groupCount: 0 }
      draft.value = focused.value
        ? formatEditable(parsed, localeProfile.value)
        : formatCanonical(parsed, localeProfile.value)
    }
  }
  lastEmitted = initialValue
  emit('update:modelValue', initialValue)
  emitState()
}

let formEl: HTMLFormElement | null = null

onMounted(() => {
  syncFromModel()
  formEl = rootEl.value?.closest('form') ?? null
  formEl?.addEventListener('reset', onFormReset)
})

onBeforeUnmount(() => {
  formEl?.removeEventListener('reset', onFormReset)
})

defineExpose({
  /** 父级编程式重置到初始值 */
  reset: onFormReset,
  focus: () => inputEl.value?.focus(),
})
</script>

<template>
  <div ref="rootEl" class="decimal-input" :class="`is-${statusCode}`">
    <label v-if="label" class="decimal-input__label" :for="name || undefined">
      {{ label }}
    </label>
    <div class="decimal-input__control">
      <input
        ref="inputEl"
        class="decimal-input__field"
        type="text"
        inputmode="decimal"
        autocomplete="off"
        :name="name || undefined"
        :value="draft"
        :disabled="disabled"
        :placeholder="placeholder"
        :aria-invalid="!isValid && statusCode !== 'empty'"
        :aria-describedby="name ? `${name}-hint` : undefined"
        @input="onInput"
        @compositionstart="onCompositionStart"
        @compositionend="onCompositionEnd"
        @focus="onFocus"
        @blur="onBlur"
        @paste="onPaste"
        @keydown="onKeydown"
      />
      <span v-if="statusCode !== 'ok' && statusCode !== 'empty'" class="decimal-input__icon" aria-hidden="true">
        <template v-if="statusCode === 'precision'">精</template>
        <template v-else-if="statusCode === 'range'">界</template>
        <template v-else-if="statusCode === 'step'">步</template>
        <template v-else-if="statusCode === 'ambiguous'">?</template>
        <template v-else>!</template>
      </span>
    </div>

    <p
      v-if="statusMessage"
      :id="name ? `${name}-hint` : undefined"
      class="decimal-input__hint"
      :class="`hint-${statusCode}`"
      role="status"
    >
      {{ statusMessage }}
    </p>

    <div v-if="ambiguity" class="decimal-input__ambiguity" role="dialog" aria-label="选择数字解释">
      <p class="decimal-input__ambiguity-title">
        原文 “<strong>{{ ambiguity.raw }}</strong>” 有两种解释, 请选择(也可直接继续编辑):
      </p>
      <div class="decimal-input__ambiguity-actions">
        <button
          v-for="(item, index) in ambiguity.interpretations"
          :key="index"
          type="button"
          class="ambiguity-btn"
          @mousedown.prevent="chooseInterpretation(index)"
        >
          {{ item.label }}
        </button>
        <button type="button" class="ambiguity-btn ambiguity-btn--ghost" @mousedown.prevent="dismissAmbiguity">
          保留原文, 我自己改
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.decimal-input {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 220px;
}

.decimal-input__label {
  font-size: 13px;
  font-weight: 600;
  color: var(--c-text-soft, #556070);
}

.decimal-input__control {
  position: relative;
  display: flex;
  align-items: center;
}

.decimal-input__field {
  width: 100%;
  padding: 8px 30px 8px 10px;
  font: inherit;
  border: 1px solid #c6ccd6;
  border-radius: 8px;
  background: #fff;
  color: #1f2733;
  transition: border-color 0.15s, box-shadow 0.15s;
}

.decimal-input__field:focus {
  outline: none;
  border-color: #4f7cf6;
  box-shadow: 0 0 0 3px rgba(79, 124, 246, 0.18);
}

.decimal-input__field:disabled {
  background: #f3f5f8;
  color: #8a94a3;
}

.decimal-input__icon {
  position: absolute;
  right: 9px;
  width: 18px;
  height: 18px;
  display: grid;
  place-items: center;
  font-size: 11px;
  font-weight: 700;
  border-radius: 50%;
  color: #fff;
  pointer-events: none;
}

.decimal-input__hint {
  margin: 0;
  font-size: 12px;
  line-height: 1.4;
}

/* 三类硬错误颜色不同, 形状(图标字)也不同 */
.is-precision .decimal-input__field,
.is-precision.decimal-input__field {
  border-color: #b7791f;
}
.is-precision .decimal-input__icon {
  background: #b7791f;
}
.hint-precision {
  color: #9a6412;
}

.is-range .decimal-input__field {
  border-color: #d64545;
}
.is-range .decimal-input__icon {
  background: #d64545;
}
.hint-range {
  color: #b42318;
}

.is-step .decimal-input__field {
  border-color: #7a5af8;
}
.is-step .decimal-input__icon {
  background: #7a5af8;
}
.hint-step {
  color: #5b3fd4;
}

.is-invalid .decimal-input__field,
.is-ambiguous .decimal-input__field {
  border-color: #d6802c;
}
.is-invalid .decimal-input__icon,
.is-ambiguous .decimal-input__icon {
  background: #d6802c;
}
.hint-invalid,
.hint-ambiguous {
  color: #b25e09;
}

.is-incomplete .decimal-input__field {
  border-color: #4f7cf6;
}
.hint-incomplete {
  color: #4f7cf6;
}

.decimal-input__ambiguity {
  margin-top: 4px;
  padding: 10px 12px;
  border: 1px solid #f0c9a0;
  border-radius: 10px;
  background: #fff8f0;
}

.decimal-input__ambiguity-title {
  margin: 0 0 8px;
  font-size: 12.5px;
  color: #7a4a17;
}

.decimal-input__ambiguity-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.ambiguity-btn {
  padding: 5px 10px;
  font-size: 12.5px;
  border: 1px solid #d6802c;
  border-radius: 999px;
  background: #fff;
  color: #9a5410;
  cursor: pointer;
}

.ambiguity-btn:hover {
  background: #fdecdb;
}

.ambiguity-btn--ghost {
  border-style: dashed;
  color: #8a6a4c;
  border-color: #cbb79f;
}
</style>
