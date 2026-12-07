<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import {
  FormatDef,
  StoredCode,
  allCodes,
  codeLabel,
  exponentOfRaw,
  findCode,
  kindLabel,
} from '../lib/format'
import { formatRatio, sub } from '../lib/rational'
import { lastBit } from '../lib/rounding'

const props = defineProps<{ fmt: FormatDef; code: StoredCode | null }>()

const emit = defineEmits<{ (e: 'update', code: StoredCode | null): void }>()

const sign = ref<1 | -1>(1)
const expRaw = ref(1)
const mant = ref(0)
const lastEdited = ref<'sign' | 'exponent' | 'fraction'>('exponent')

const expMax = computed(() => 2 ** props.fmt.expBits - 1)

const built = computed<StoredCode | null>(() => findCode(props.fmt, sign.value, expRaw.value, mant.value))

const expLabels = computed(() =>
  Array.from({ length: expMax.value + 1 }, (_, raw) => {
    if (raw === 0) return { raw, title: '0', sub: '零/非正规' }
    if (raw === expMax.value) return { raw, title: String(raw), sub: '越界' }
    return { raw, title: String(raw), sub: `2^${exponentOfRaw(props.fmt, raw)}` }
  }),
)

const mantLabels = computed(() => {
  const n = 2 ** props.fmt.fracBits - 1
  return Array.from({ length: n + 1 }, (_, m) => ({
    mant: m,
    bits: m.toString(2).padStart(props.fmt.fracBits, '0'),
    odd: (m & 1) === 1,
  }))
})

function syncFromCode(c: StoredCode | null) {
  if (!c) return
  if (c.kind === 'zero') {
    sign.value = 1
    expRaw.value = 0
    mant.value = 0
    return
  }
  sign.value = c.sign as 1 | -1
  expRaw.value = c.expRaw
  mant.value = c.mant
}

watch(
  () => [props.code?.sign, props.code?.expRaw, props.code?.mant, props.fmt.id],
  () => syncFromCode(props.code),
  { immediate: true },
)

// 学生点指数或有效位后，把拼出来的代码交给父组件画数轴
watch([sign, expRaw, mant], () => emit('update', built.value))

watch(
  () => props.fmt.id,
  () => {
    expRaw.value = Math.min(expRaw.value, expMax.value)
    mant.value = Math.min(mant.value, 2 ** props.fmt.fracBits - 1)
  },
)

const pos = computed(() => {
  const codes = allCodes(props.fmt)
  if (!built.value) return -1
  return codes.findIndex((c) => c.kind === built.value!.kind && c.sign === built.value!.sign && c.expRaw === built.value!.expRaw && c.mant === built.value!.mant)
})

const neighbours = computed(() => {
  const codes = allCodes(props.fmt)
  if (pos.value < 0) return { prev: null, next: null }
  return {
    prev: pos.value > 0 ? codes[pos.value - 1]! : null,
    next: pos.value < codes.length - 1 ? codes[pos.value + 1]! : null,
  }
})

const gapPrev = computed(() => {
  if (!neighbours.value.prev || !built.value) return '—'
  return formatRatio(sub(built.value.value, neighbours.value.prev.value))
})
const gapNext = computed(() => {
  if (!neighbours.value.next || !built.value) return '—'
  return formatRatio(sub(neighbours.value.next.value, built.value.value))
})
</script>

<template>
  <div class="rev">
    <p class="sub intro">
      反过来也行：直接点指数原始值或有效位，看这一组位拼出来的是哪个数。数轴和夹住它的两个邻值会跟着动。
    </p>

    <div class="rev-row">
      <span class="rev-label">符号</span>
      <div class="seg">
        <button :class="{ on: sign === 1 }" @click="sign = 1; lastEdited = 'sign'">正</button>
        <button :class="{ on: sign === -1 }" @click="sign = -1; lastEdited = 'sign'">负</button>
      </div>
    </div>

    <div class="rev-row">
      <span class="rev-label">指数原始值</span>
      <div class="btn-grid exp-grid">
        <button
          v-for="e in expLabels"
          :key="e.raw"
          class="bit-btn"
          :class="{ on: expRaw === e.raw }"
          @click="expRaw = e.raw; lastEdited = 'exponent'"
        >
          <span class="mono big">{{ e.title }}</span>
          <small>{{ e.sub }}</small>
        </button>
      </div>
    </div>

    <div class="rev-row">
      <span class="rev-label">有效位（{{ fmt.fracBits }} 位）</span>
      <div class="btn-grid frac-grid">
        <button
          v-for="m in mantLabels"
          :key="m.mant"
          class="bit-btn mono"
          :class="{ on: mant === m.mant, odd: m.odd }"
          @click="mant = m.mant; lastEdited = 'fraction'"
        >{{ m.bits }}</button>
      </div>
    </div>

    <div v-if="built" class="rev-out">
      <div class="rev-value">
        <span class="muted">拼出来是</span>
        <span class="mono big-value">{{ codeLabel(built) }}</span>
        <span class="pill">{{ kindLabel(built) }}</span>
        <span v-if="built.kind !== 'zero'" class="pill">末位 {{ lastBit(built) }}</span>
      </div>
      <div class="rev-neigh">
        <div>
          <span class="muted">左边一格</span>
          <div class="mono">{{ neighbours.prev ? codeLabel(neighbours.prev) : '没有（已到最小）' }}</div>
          <small class="muted">往下 {{ gapPrev }}</small>
        </div>
        <div>
          <span class="muted">右边一格</span>
          <div class="mono">{{ neighbours.next ? codeLabel(neighbours.next) : '没有（已到最大）' }}</div>
          <small class="muted">往上 {{ gapNext }}</small>
        </div>
      </div>
      <p class="note">
        {{ built.kind === 'zero'
          ? '指数字段与有效位全 0，就是零。'
          : built.kind === 'subnormal'
            ? `非正规数：没有隐藏的开头 1，直接按 0.${mant.toString(2).padStart(fmt.fracBits, '0')} × 2^${fmt.emin} 读。`
            : `正规数：有效位前面藏着 1，读作 1.${mant.toString(2).padStart(fmt.fracBits, '0')} × 2^(${exponentOfRaw(fmt, expRaw)})。` }}
      </p>
      <p v-if="expRaw === expMax" class="err">
        指数原始值全 1：本页把它当作"超出范围"信号，不算一个正常可存数，只用来提醒最大值还留着一格余量。
      </p>
    </div>
  </div>
</template>

<style scoped>
.rev {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.intro {
  margin: 0;
}

.rev-row {
  display: flex;
  align-items: center;
  gap: 12px;
}

.rev-label {
  width: 108px;
  flex: none;
  font-size: 12px;
  color: var(--muted);
}

.btn-grid {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.bit-btn {
  border: 1px solid var(--border);
  background: var(--surface-2);
  border-radius: 8px;
  padding: 5px 10px;
  cursor: pointer;
  color: var(--ink);
  font-family: inherit;
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  line-height: 1.25;
}

.bit-btn small {
  font-size: 10.5px;
  color: var(--muted);
}

.bit-btn:hover {
  border-color: var(--baseline);
}

.bit-btn.on {
  background: var(--ink);
  border-color: var(--ink);
  color: var(--surface);
}

.bit-btn.on small {
  color: var(--surface);
  opacity: 0.8;
}

.bit-btn.odd .big,
.bit-btn.odd {
  color: var(--series-2);
}

.bit-btn.on.odd {
  color: var(--surface);
}

.big {
  font-size: 15px;
  font-weight: 600;
}

.rev-out {
  border-top: 1px solid var(--grid);
  padding-top: 12px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.rev-value {
  display: flex;
  align-items: baseline;
  gap: 10px;
  flex-wrap: wrap;
}

.big-value {
  font-size: 24px;
  font-weight: 650;
}

.rev-neigh {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 14px;
  font-size: 14px;
}

.rev-neigh small {
  font-size: 11.5px;
}

.note {
  margin: 0;
}
</style>
