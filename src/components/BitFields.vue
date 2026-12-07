<script setup lang="ts">
import { computed } from 'vue'
import { FormatDef, StoredCode, bitsOf, exponentOfRaw, kindLabel, codeLabel, describeCode } from '../lib/format'

const props = defineProps<{
  fmt: FormatDef
  code: StoredCode | null
  /** 选中的字段，用来高亮 */
  highlight: 'sign' | 'exponent' | 'fraction' | null
  /** 是否允许点按字段（反查模式） */
  clickable?: boolean
  /** 由输入带来的"将选未选"提示 */
  hint?: string
}>()

const emit = defineEmits<{
  (e: 'pick', field: 'sign' | 'exponent' | 'fraction'): void
}>()

const bits = computed(() => (props.code ? bitsOf(props.fmt, props.code) : null))

const expRange = computed(() => {
  if (!props.code) return ''
  const raw = props.code.expRaw
  if (raw === 0) return '全 0：非正规数 / 零'
  if (raw === 2 ** props.fmt.expBits - 1) return `${raw} = 全 1`
  return `${raw} → 指数 ${exponentOfRaw(props.fmt, raw)}`
})

const expRule = computed(() => {
  const f = props.fmt
  return `指数字段 ${f.expBits} 位，可取的原始值 0…${2 ** f.expBits - 1}。原始值 0 留给零和非正规数；1…${2 ** f.expBits - 2} 是正规数，真实指数 = 原始值 − ${f.bias}，从 ${f.emin} 到 ${f.emax}；原始值全 1（${2 ** f.expBits - 1}）本页当作越界，让最大值还留着一格余量。`
})

function click(field: 'sign' | 'exponent' | 'fraction') {
  if (props.clickable) emit('pick', field)
}
</script>

<template>
  <div class="bits-card">
    <div class="bits" :class="{ clickable }">
      <button
        class="field sign"
        :class="{ on: highlight === 'sign' }"
        type="button"
        :disabled="!clickable"
        @click="click('sign')"
        title="符号位"
      >
        <span class="field-name">符号</span>
        <span class="field-bits mono">{{ bits ? bits.sign : '–' }}</span>
        <span class="field-note">{{ code ? (code.kind === 'zero' ? '零' : code.sign === -1 ? '负' : '正') : '' }}</span>
      </button>
      <button
        class="field exp"
        :class="{ on: highlight === 'exponent' }"
        type="button"
        :disabled="!clickable"
        @click="click('exponent')"
        title="指数字段"
      >
        <span class="field-name">指数</span>
        <span class="field-bits mono">{{ bits ? bits.exponent : '–' }}</span>
        <span class="field-note">{{ expRange }}</span>
      </button>
      <button
        class="field frac"
        :class="{ on: highlight === 'fraction' }"
        type="button"
        :disabled="!clickable"
        @click="click('fraction')"
        title="有效位"
      >
        <span class="field-name">有效位</span>
        <span class="field-bits mono">{{ bits ? bits.fraction : '–' }}</span>
        <span class="field-note">{{ bits ? `${bits.fraction.length} 位` : '' }}</span>
      </button>
    </div>

    <div v-if="code" class="bits-read">
      <div class="read-row">
        <span class="pill">{{ kindLabel(code) }}</span>
        <span class="mono read-value">{{ code.kind === 'zero' ? '0' : codeLabel(code) }}</span>
        <button
          v-if="clickable"
          type="button"
          class="btn small"
          @click="click('fraction')"
        >点有效位反查</button>
      </div>
      <p class="read-desc">{{ describeCode(fmt, code) }}</p>
      <p class="read-desc">{{ expRule }}</p>
      <p v-if="code.kind !== 'zero'" class="read-desc">
        字段拆开看：符号 {{ code.sign === -1 ? '负' : '正' }}，指数字段 {{ bits!.exponent }}（{{ expRange }}），
        有效位 {{ bits!.fraction }}；末位是 {{ bits!.fraction.slice(-1) }}，正中取舍时就比它。
      </p>
      <p v-if="hint" class="hint">{{ hint }}</p>
    </div>
  </div>
</template>

<style scoped>
.bits-card {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.bits {
  display: grid;
  grid-template-columns: 0.8fr 1.4fr 1.6fr;
  gap: 8px;
}

.field {
  display: flex;
  flex-direction: column;
  gap: 4px;
  border: 1px solid var(--border);
  background: var(--surface-2);
  border-radius: 10px;
  padding: 8px 12px;
  text-align: left;
  font-family: inherit;
  color: var(--ink);
}

.field.clickable {
  cursor: pointer;
}

.field.clickable:hover {
  border-color: var(--baseline);
}

.field.on {
  border-color: var(--ink);
  box-shadow: inset 0 0 0 1px var(--ink);
}

.field:disabled {
  cursor: default;
}

.field-name {
  font-size: 11px;
  color: var(--muted);
  letter-spacing: 0.06em;
}

.field-bits {
  font-size: 19px;
  letter-spacing: 0.18em;
  font-weight: 600;
}

.field-note {
  font-size: 11.5px;
  color: var(--ink-2);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.bits-read {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.read-row {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}

.read-value {
  font-size: 18px;
  font-weight: 650;
}

.read-desc {
  margin: 0;
  font-size: 13px;
  color: var(--ink-2);
}

.hint {
  margin: 0;
  font-size: 13px;
  color: var(--series-2);
}

.btn.small {
  padding: 3px 9px;
  font-size: 12px;
  margin-left: auto;
}
</style>
