<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { parseExpr, ExprParseError, evaluate, formatPx } from '../lib/expr'
import type { ResolveContext, ResolveKind } from '../lib/expr'

const props = withDefaults(
  defineProps<{
    /** 当前已生效的表达式（来自 stage config） */
    modelValue: string
    /** 输入框占位提示 */
    placeholder?: string
    /** 用于即时预览的换算语境；不传则只显示 CSS 编译结果 */
    kind?: ResolveKind
    context?: ResolveContext | null
    /** 测试钩子 */
    testId?: string
  }>(),
  {
    placeholder: '如 2em、2rem + 8px',
    kind: undefined,
    context: null,
    testId: undefined,
  },
)

const emit = defineEmits<{
  /** 输入内容解析合法时立即提交（父级负责历史与配置） */
  (e: 'commit', value: string): void
}>()

const inputEl = ref<HTMLInputElement | null>(null)
const text = ref(props.modelValue)
const focused = ref(false)

// 外部（撤销 / 预设 / 快照同步）改变已生效值时同步草稿
watch(
  () => props.modelValue,
  (v) => {
    text.value = v
  },
)

const parsed = computed<{ error: string | null; expr: ReturnType<typeof parseExpr> | null }>(() => {
  if (!text.value.trim()) return { error: '不能为空', expr: null }
  try {
    return { error: null, expr: parseExpr(text.value) }
  } catch (err) {
    return { error: err instanceof ExprParseError ? err.message : '写法无法识别', expr: null }
  }
})

const isInvalid = computed(() => text.value.trim().length > 0 && parsed.value.error !== null)
const isEmpty = computed(() => text.value.trim().length === 0)

const previewPx = computed<number | null>(() => {
  if (!parsed.value.expr || !props.kind || !props.context) return null
  return evaluate(parsed.value.expr, props.kind, props.context)
})

function onInput(e: Event) {
  // 单向 :value 绑定，需要先把 DOM 里的新文本同步进草稿，解析计算才会更新
  text.value = (e.target as HTMLInputElement).value
  if (parsed.value.expr && !parsed.value.error) {
    // 合法即提交：父级会比较是否真的变化并记历史
    emit('commit', text.value.trim())
  }
}

defineExpose({
  focus: () => inputEl.value?.focus(),
  inputEl,
})
</script>

<template>
  <div class="expr-field">
    <div class="expr-input-wrap">
      <input
        ref="inputEl"
        class="expr-input"
        :class="{ invalid: isInvalid }"
        type="text"
        :value="text"
        :placeholder="placeholder"
        :data-testid="testId"
        spellcheck="false"
        autocomplete="off"
        autocapitalize="off"
        @input="onInput"
        @focus="focused = true"
        @blur="focused = false"
      />
      <span v-if="parsed.expr" class="expr-status-icon ok" aria-hidden="true">✓</span>
      <span v-else-if="isInvalid" class="expr-status-icon err" aria-hidden="true">!</span>
    </div>

    <div v-if="isInvalid" class="expr-feedback error" role="alert" :data-testid="`${testId}-error`">
      <span>⚠</span>
      <span>{{ parsed.error }}<br />画面仍保留上一次生效的 <code>{{ modelValue }}</code></span>
    </div>
    <div v-else-if="parsed.expr" class="expr-feedback preview">
      <span>
        合法写法 → CSS <code>{{ parsed.expr.css }}</code>
        <template v-if="previewPx != null && Number.isFinite(previewPx)">
          ｜ 当前语境 ≈ <code>{{ formatPx(previewPx) }}px</code>
        </template>
      </span>
    </div>
    <div v-else-if="isEmpty" class="expr-feedback error" role="alert">
      <span>⚠</span><span>不能为空；画面仍使用 <code>{{ modelValue }}</code></span>
    </div>
    <div v-else-if="!focused" class="applied-note">当前生效：<code>{{ modelValue }}</code></div>
  </div>
</template>
