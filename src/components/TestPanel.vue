<script setup lang="ts">
/**
 * 复现与手动验证面板:
 * - 一键填入负零 / 跨零点 / 含不换行空格的例子
 * - 步进往返计数器
 * - IME 组词、粘贴歧义的操作指引
 */
import { ref } from 'vue'
import DecimalInput from './DecimalInput.vue'
import type { InputStatePayload } from './types'

const playground = ref<string | null>('-0')
const playgroundState = ref<InputStatePayload | null>(null)

function onState(p: InputStatePayload): void {
  playgroundState.value = p
}

/** 例子: 文本同时标注是否含特殊空白 */
interface Example {
  title: string
  text: string
  locale: 'dot' | 'comma'
  hint: string
}

// 注意: 字符串里的 " " 是 NBSP(U+00A0), " " 是 NNBSP(U+202F)
const examples: Example[] = [
  {
    title: '负零 -0',
    text: '-0',
    locale: 'dot',
    hint: '失焦后负号保留; 校验按数值 0 通过; 向下步进得到 -0.1',
  },
  {
    title: '带尾随零的负零 -0.00',
    text: '-0.00',
    locale: 'dot',
    hint: '尾随零在编辑中保留, 失焦规范化仍显示 -0.00',
  },
  {
    title: '跨零点小数 -0.01',
    text: '-0.01',
    locale: 'dot',
    hint: '配合 ↑/↓ 键可在 0 两侧来回, 结果对得齐',
  },
  {
    title: '含 NBSP 的千分位 1 234.56',
    text: '1 234.56',
    locale: 'dot',
    hint: '不换行空格(U+00A0)被当作分组符正确识别',
  },
  {
    title: '逗号习惯 + NNBSP 1 234,56',
    text: '1 234,56',
    locale: 'comma',
    hint: '窄不换行空格(U+202F), 法语区常见写法',
  },
  {
    title: '粘贴歧义 1.234(点表)',
    text: '1.234',
    locale: 'dot',
    hint: '点下「模拟粘贴」才会弹两种解释; 直接敲键不打扰',
  },
  {
    title: '粘贴歧义 1,234(逗号表)',
    text: '1,234',
    locale: 'comma',
    hint: '可解释为 1.234 或 1234, 原文会一直显示到你选择',
  },
  {
    title: '超精度 1.2345(精度 2)',
    text: '1.2345',
    locale: 'dot',
    hint: '琥珀色「精」标记',
  },
  {
    title: '超范围 9999(上界 1000)',
    text: '9999',
    locale: 'dot',
    hint: '红色「界」标记',
  },
]

const exampleLocale = ref<'dot' | 'comma'>('dot')

function fillExample(ex: Example): void {
  // 先切 locale 并清空, 两帧后通过真实 paste 事件注入(可触发歧义弹层)
  exampleLocale.value = ex.locale
  playground.value = null
  requestAnimationFrame(() => {
    requestAnimationFrame(() => simulatePaste(ex.text))
  })
}

const inputRef = ref<InstanceType<typeof DecimalInput> | null>(null)

function simulatePaste(text: string): void {
  // 通过子组件内部 input 派发真实 paste 事件, 覆盖 onPaste 分支
  const root = (inputRef.value as unknown as { $el?: HTMLElement })?.$el
  const input = root?.querySelector('input') ?? null
  if (!input) return
  input.focus()
  const dt = new DataTransfer()
  dt.setData('text/plain', text)
  const event = new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true })
  input.dispatchEvent(event)
}

// 步进往返演示: 直接在引擎层跑, 避免依赖焦点
import { applyStep, valueFromNormalized, valueToNormalized, type NumberConfig } from '../number-engine'

const stepConfig: NumberConfig = {
  precision: 4,
  min: '-1',
  max: '1',
  step: '0.025',
}
const roundtrip = ref<{ start: string; current: string; ups: number; downs: number; log: string[] }>({
  start: '0',
  current: '0',
  ups: 0,
  downs: 0,
  log: [],
})

function bump(direction: 1 | -1): void {
  const cur = valueFromNormalized(roundtrip.value.current) ?? { digits: '0', negative: false }
  const next = applyStep(cur, stepConfig, direction)
  roundtrip.value.current = valueToNormalized(next)
  if (direction === 1) roundtrip.value.ups++
  else roundtrip.value.downs++
  roundtrip.value.log.unshift(
    `${direction === 1 ? '↑' : '↓'} => ${roundtrip.value.current}`,
  )
  roundtrip.value.log = roundtrip.value.log.slice(0, 8)
}

function resetRoundtrip(): void {
  roundtrip.value = { start: '0', current: '0', ups: 0, downs: 0, log: [] }
}
</script>

<template>
  <section class="test-panel">
    <h2>复现与手动验证面板</h2>

    <div class="test-panel__play">
      <DecimalInput
        ref="inputRef"
        v-model="playground"
        :locale="exampleLocale"
        name="playground"
        label="试验输入框(精度 2 / 范围 -1000~1000 / 步长 0.01)"
        :precision="2"
        min="-1000"
        max="1000"
        step="0.01"
        placeholder="试着先打负号, 或只打一个小数点"
        @state="onState"
      />
      <p class="test-panel__state">
        当前状态码:
        <code>{{ playgroundState?.code ?? '—' }}</code>
        <span v-if="playgroundState?.message"> · {{ playgroundState.message }}</span>
      </p>
    </div>

    <div class="test-panel__examples">
      <h3>一键例子(走模拟粘贴通道, 可触发歧义)</h3>
      <div class="example-grid">
        <button
          v-for="ex in examples"
          :key="ex.title"
          type="button"
          class="example-btn"
          @click="fillExample(ex)"
        >
          <strong>{{ ex.title }}</strong>
          <small>{{ ex.hint }}</small>
        </button>
      </div>
      <p class="test-panel__tip">
        IME 组词验证: 切到中文输入法, 在输入框里敲拼音候选(如「yi.er」选词), 组词期间不会触发解析,
        候选上屏后才校验。粘贴验证: 复制任意数字文本后 Ctrl/Cmd+V; 出现两种解释时原文保持不动。
      </p>
    </div>

    <div class="test-panel__step">
      <h3>
        步进往返(步长 0.025, 范围 ±1, bigint 整数运算)
      </h3>
      <div class="step-row">
        <button type="button" class="btn" @click="bump(-1)">↓ 减一步</button>
        <div class="step-value">
          <strong>{{ roundtrip.current }}</strong>
          <small>↑{{ roundtrip.ups }} 次 / ↓{{ roundtrip.downs }} 次</small>
        </div>
        <button type="button" class="btn" @click="bump(1)">↑ 加一步</button>
        <button type="button" class="btn btn--ghost" @click="resetRoundtrip">归零</button>
      </div>
      <ul class="step-log">
        <li v-for="(line, i) in roundtrip.log" :key="i">{{ line }}</li>
      </ul>
      <p class="test-panel__tip">
        在小数边界反复增减后再反向操作同样次数, 当前值会精确回到起点, 没有浮点漂移。
      </p>
    </div>
  </section>
</template>

<style scoped>
.test-panel {
  background: #fff;
  border: 1px solid #e3e7ee;
  border-radius: 14px;
  padding: 18px 20px;
  margin-top: 20px;
}

.test-panel h2 {
  margin: 0 0 14px;
  font-size: 17px;
}

.test-panel h3 {
  font-size: 13.5px;
  margin: 0 0 10px;
  color: #344054;
}

.test-panel__play {
  max-width: 360px;
  margin-bottom: 20px;
}

.test-panel__state {
  font-size: 12.5px;
  color: #667085;
  margin: 8px 0 0;
}

.test-panel__state code {
  background: #eef2f7;
  padding: 1px 7px;
  border-radius: 6px;
  color: #344054;
}

.example-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(220px, 1fr));
  gap: 10px;
}

.example-btn {
  text-align: left;
  border: 1px solid #d8deea;
  background: #fafbfd;
  border-radius: 10px;
  padding: 10px 12px;
  cursor: pointer;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.example-btn:hover {
  border-color: #4f7cf6;
  background: #f4f7ff;
}

.example-btn strong {
  font-size: 13px;
  color: #1f2733;
}

.example-btn small {
  font-size: 11.5px;
  color: #7a8699;
  line-height: 1.4;
}

.test-panel__tip {
  font-size: 12px;
  color: #7a8699;
  line-height: 1.6;
  margin: 12px 0 0;
}

.test-panel__step {
  margin-top: 22px;
  padding-top: 16px;
  border-top: 1px dashed #e3e7ee;
}

.step-row {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
}

.step-value {
  display: flex;
  flex-direction: column;
  align-items: center;
  min-width: 120px;
  padding: 6px 18px;
  background: #f6f8fb;
  border-radius: 10px;
}

.step-value strong {
  font-size: 18px;
  font-variant-numeric: tabular-nums;
}

.step-value small {
  font-size: 11px;
  color: #8a94a3;
}

.btn {
  border: 1px solid #c6ccd6;
  background: #fff;
  border-radius: 8px;
  padding: 8px 14px;
  font-size: 13px;
  cursor: pointer;
}

.btn--ghost {
  border-style: dashed;
  color: #667085;
}

.step-log {
  margin: 10px 0 0;
  padding-left: 18px;
  font-size: 12px;
  color: #667085;
  font-variant-numeric: tabular-nums;
  max-height: 130px;
  overflow: auto;
}
</style>
