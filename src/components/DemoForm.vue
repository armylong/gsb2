<script setup lang="ts">
/**
 * 单张演示表: 两个金额字段完全独立, 各自带配置(精度/上下界/步长)。
 * 提交值永远是点号规范化字符串, 与界面显示习惯无关。
 */
import { computed, reactive, ref } from 'vue'
import DecimalInput from './DecimalInput.vue'
import type { InputStatePayload } from './types'

const props = defineProps<{
  locale: 'dot' | 'comma'
  title: string
}>()

interface FieldConfig {
  label: string
  name: string
  precision: number
  min: string | null
  max: string | null
  step: string | null
  placeholder: string
}

const fieldAConfig: FieldConfig = {
  label: '金额 A(单价)',
  name: 'amountA',
  precision: 2,
  min: '-1000',
  max: '5000',
  step: '0.01',
  placeholder: '例如 12.34',
}

const fieldBConfig: FieldConfig = {
  label: '金额 B(合计, 步长 0.1)',
  name: 'amountB',
  precision: 3,
  min: '-9999.999',
  max: '9999.999',
  step: '0.1',
  placeholder: '例如 -0.5',
}

const form = reactive({
  amountA: '1234.5' as string | null,
  amountB: '-0' as string | null,
})

const fieldStates = reactive<Record<string, InputStatePayload>>({
  amountA: { name: 'amountA', code: 'empty', message: '', valid: false },
  amountB: { name: 'amountB', code: 'empty', message: '', valid: false },
})

function onState(payload: InputStatePayload): void {
  fieldStates[payload.name] = payload
}

const allValid = computed(
  () => fieldStates.amountA.valid && fieldStates.amountB.valid,
)

interface SubmitRecord {
  at: string
  locale: string
  payload: Record<string, string | null>
}

const submissions = ref<SubmitRecord[]>([])

function onSubmit(event: Event): void {
  event.preventDefault()
  submissions.value.unshift({
    at: new Date().toLocaleTimeString(),
    locale: props.locale,
    payload: { amountA: form.amountA, amountB: form.amountB },
  })
}

/** 临时切换显示习惯: 只换显示, 不改 modelValue, 也不影响另一张表 */
const displayOverride = ref<'dot' | 'comma' | null>(null)
const effectiveLocale = computed<'dot' | 'comma'>(
  () => displayOverride.value ?? props.locale,
)

const formEl = ref<HTMLFormElement | null>(null)

function onReset(): void {
  // reset 事件在浏览器还原 DOM 后触发; 用 nextTick 让组件自己的 reset 监听先跑完
  // 这里仅清提交记录与临时习惯
  submissions.value = []
  displayOverride.value = null
}

defineExpose({ formEl })
</script>

<template>
  <section class="demo-card">
    <header class="demo-card__head">
      <h2>{{ title }}</h2>
      <p class="demo-card__sub">
        本表习惯: <strong>{{ locale === 'dot' ? '点小数 1,234.56' : '逗号小数 1.234,56' }}</strong>
      </p>
      <div class="locale-switch">
        <span>临时显示习惯:</span>
        <button
          type="button"
          class="chip"
          :class="{ 'chip--on': displayOverride === null }"
          @click="displayOverride = null"
        >
          用本表默认
        </button>
        <button
          type="button"
          class="chip"
          :class="{ 'chip--on': effectiveLocale === 'dot' }"
          @click="displayOverride = 'dot'"
        >
          点小数
        </button>
        <button
          type="button"
          class="chip"
          :class="{ 'chip--on': effectiveLocale === 'comma' }"
          @click="displayOverride = 'comma'"
        >
          逗号小数
        </button>
      </div>
    </header>

    <form ref="formEl" class="demo-form" @submit="onSubmit" @reset="onReset">
      <div class="demo-form__grid">
        <DecimalInput
          v-model="form.amountA"
          :locale="effectiveLocale"
          :name="fieldAConfig.name"
          :label="fieldAConfig.label"
          :precision="fieldAConfig.precision"
          :min="fieldAConfig.min"
          :max="fieldAConfig.max"
          :step="fieldAConfig.step"
          :placeholder="fieldAConfig.placeholder"
          @state="onState"
        />
        <DecimalInput
          v-model="form.amountB"
          :locale="effectiveLocale"
          :name="fieldBConfig.name"
          :label="fieldBConfig.label"
          :precision="fieldBConfig.precision"
          :min="fieldBConfig.min"
          :max="fieldBConfig.max"
          :step="fieldBConfig.step"
          :placeholder="fieldBConfig.placeholder"
          @state="onState"
        />
      </div>

      <div class="demo-form__meta">
        <div class="model-values">
          <h3>当前 modelValue(与显示习惯无关, 统一点号)</h3>
          <pre>{{ JSON.stringify(form, null, 2) }}</pre>
        </div>
        <div class="validity" :class="{ 'validity--bad': !allValid }">
          {{ allValid ? '✓ 两字段均有效, 可以提交' : '× 存在未通过校验或未完成的字段' }}
        </div>
      </div>

      <div class="demo-form__actions">
        <button type="submit" class="btn btn--primary" :disabled="!allValid">
          提交到演示结果
        </button>
        <button type="reset" class="btn">表单重置(恢复草稿与提示)</button>
      </div>
    </form>

    <div v-if="submissions.length" class="submissions">
      <h3>本表提交记录(提交给演示表的统一数值格式)</h3>
      <ul>
        <li v-for="(item, i) in submissions" :key="i" class="submission">
          <span class="submission__time">{{ item.at }} · {{ item.locale }} 表</span>
          <code>{{ JSON.stringify(item.payload) }}</code>
        </li>
      </ul>
    </div>
  </section>
</template>

<style scoped>
.demo-card {
  background: #fff;
  border: 1px solid #e3e7ee;
  border-radius: 14px;
  padding: 18px 20px;
  box-shadow: 0 1px 3px rgba(16, 24, 40, 0.06);
}

.demo-card__head h2 {
  margin: 0 0 4px;
  font-size: 17px;
}

.demo-card__sub {
  margin: 0 0 10px;
  color: #667085;
  font-size: 13px;
}

.locale-switch {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  font-size: 12.5px;
  color: #667085;
  margin-bottom: 14px;
}

.chip {
  border: 1px solid #c6ccd6;
  background: #fff;
  border-radius: 999px;
  padding: 3px 10px;
  font-size: 12px;
  cursor: pointer;
  color: #475467;
}

.chip--on {
  border-color: #4f7cf6;
  background: #eef3ff;
  color: #2f5bd6;
  font-weight: 600;
}

.demo-form__grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(240px, 1fr));
  gap: 16px;
}

.demo-form__meta {
  margin-top: 16px;
  display: flex;
  gap: 16px;
  align-items: flex-start;
  flex-wrap: wrap;
}

.model-values {
  flex: 1 1 260px;
}

.model-values h3 {
  margin: 0 0 6px;
  font-size: 12px;
  color: #667085;
  font-weight: 600;
}

.model-values pre {
  margin: 0;
  background: #f6f8fb;
  border: 1px solid #e7ebf2;
  border-radius: 8px;
  padding: 10px 12px;
  font-size: 12.5px;
}

.validity {
  font-size: 13px;
  padding: 8px 12px;
  border-radius: 8px;
  background: #ecfdf3;
  color: #067647;
  border: 1px solid #abefc6;
  white-space: nowrap;
}

.validity--bad {
  background: #fef3f2;
  color: #b42318;
  border-color: #fecdca;
}

.demo-form__actions {
  margin-top: 16px;
  display: flex;
  gap: 10px;
}

.btn {
  border: 1px solid #c6ccd6;
  background: #fff;
  border-radius: 8px;
  padding: 8px 16px;
  font-size: 13.5px;
  cursor: pointer;
  color: #344054;
}

.btn--primary {
  border-color: #4f7cf6;
  background: #4f7cf6;
  color: #fff;
}

.btn--primary:disabled {
  background: #a9bffb;
  border-color: #a9bffb;
  cursor: not-allowed;
}

.submissions {
  margin-top: 18px;
  border-top: 1px dashed #e3e7ee;
  padding-top: 12px;
}

.submissions h3 {
  margin: 0 0 8px;
  font-size: 13px;
  color: #475467;
}

.submission {
  display: flex;
  gap: 10px;
  align-items: baseline;
  font-size: 12.5px;
  margin-bottom: 6px;
}

.submission__time {
  color: #98a2b3;
  min-width: 130px;
}

.submission code {
  background: #f6f8fb;
  padding: 2px 8px;
  border-radius: 6px;
}
</style>
