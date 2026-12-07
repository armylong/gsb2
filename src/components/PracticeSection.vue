<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { DEMOS, Demo, readScenario, buildQuestion, ExerciseQuestion, ScenarioReading } from '../lib/demos'
import { FormatDef } from '../lib/format'
import { parseDecimal } from '../lib/rational'
import { RuleId, RULES } from '../lib/rounding'

const props = defineProps<{
  fmt: FormatDef
  fmtId: string
  inputs: { text: string; parsed: ReturnType<typeof parseDecimal> | null; error: string }[]
}>()

const emit = defineEmits<{ (e: 'use', text: string): void }>()

interface Step {
  demo: Demo
  number: string
  question: ExerciseQuestion
  reading: ScenarioReading
}

const stepIndex = ref(0)
const picked = ref<string | null>(null)
const revealed = ref(false)

function buildSteps(fmt: FormatDef): Step[] {
  return DEMOS.map((demo) => {
    const parsed = parseDecimal(demo.input)
    const reading = readScenario(fmt, demo, parsed.value)
    const question = buildQuestion(fmt, demo, parsed.value, reading)
    return { demo, number: demo.input, question, reading }
  })
}

const steps = computed(() => buildSteps(props.fmt))
const current = computed(() => steps.value[Math.min(stepIndex.value, steps.value.length - 1)]!)

const correct = computed(() => revealed.value && picked.value === current.value.question.answer)

function pick(option: string) {
  if (revealed.value) return
  picked.value = option
}

function reveal() {
  if (!picked.value) return
  revealed.value = true
}

function goto(i: number) {
  stepIndex.value = Math.max(0, Math.min(steps.value.length - 1, i))
  picked.value = null
  revealed.value = false
}

function next() {
  goto(stepIndex.value + 1)
}

// 换格式后，题目条件重新核对：清空猜测，提示哪些题型变了
const changedNotes = ref<string[]>([])
watch(
  () => props.fmtId,
  () => {
    picked.value = null
    revealed.value = false
    changedNotes.value = steps.value
      .filter((s) => !s.reading.intentHolds && !s.demo.home)
      .map((s) => `${s.demo.title}（${s.demo.input}）：${s.reading.intentNote}`)
  },
  { immediate: true },
)

const ruleLabel = computed(() => {
  const r = RULES.find((x) => x.id === current.value.demo.rule) as { name: string }
  return r.name
})
</script>

<template>
  <section class="card practice">
    <div class="card-head">
      <h2>小练习 · 先猜，再揭晓</h2>
      <div class="row">
        <button class="btn" :disabled="stepIndex === 0" @click="goto(stepIndex - 1)">上一步</button>
        <span class="pill mono">{{ stepIndex + 1 }} / {{ steps.length }}</span>
        <button class="btn" :disabled="stepIndex >= steps.length - 1" @click="next">下一步</button>
      </div>
    </div>

    <div v-if="changedNotes.length" class="format-change">
      <h3>换档后，这 {{ changedNotes.length }} 道题的条件变了</h3>
      <ul>
        <li v-for="(n, i) in changedNotes" :key="i">{{ n }}</li>
      </ul>
      <p>每道题的选项和答案都已按当前档位重新核对，原来的猜测不再作数。</p>
    </div>

    <div class="demo-strip">
      <button
        v-for="(s, i) in steps"
        :key="s.demo.id"
        class="chip"
        :class="{ on: i === stepIndex, warn: !s.reading.intentHolds && !s.demo.home }"
        @click="goto(i)"
      >
        {{ s.demo.title }}
      </button>
    </div>

    <div class="step-body">
      <div class="q-main">
        <div class="q-meta">
          <span class="pill">按"{{ ruleLabel }}"</span>
          <span class="pill">{{ fmt.name }}</span>
          <span v-if="!current.reading.intentHolds" class="pill warn-pill">
            {{ current.demo.home ? '另一档的题' : '条件已变' }}
          </span>
        </div>
        <h3 class="q-title">{{ current.demo.title }} · <span class="mono">{{ current.number }}</span></h3>
        <p class="q-prompt">{{ current.question.prompt }}</p>

        <div class="options">
          <button
            v-for="opt in current.question.options"
            :key="opt"
            class="option"
            :class="{
              on: picked === opt,
              right: revealed && opt === current.question.answer,
              wrong: revealed && picked === opt && opt !== current.question.answer,
            }"
            :disabled="revealed"
            @click="pick(opt)"
          >
            <span class="mono">{{ opt }}</span>
          </button>
        </div>

        <div class="row">
          <button class="btn primary" :disabled="!picked || revealed" @click="reveal">揭晓</button>
          <button class="btn" v-if="revealed" @click="revealed = false; picked = null">再猜一次</button>
          <button class="btn" :disabled="stepIndex >= steps.length - 1" @click="next">下一题</button>
        </div>

        <div v-if="revealed" class="answer" :class="{ ok: correct, no: !correct }">
          <div class="answer-head">
            <strong>{{ correct ? '答对了' : picked ? '这次没选对' : '没有选' }}</strong>
            <span class="mono">答案 {{ current.question.answer }}</span>
          </div>
          <p>{{ current.question.reason }}</p>
        </div>

        <p v-if="current.reading.intentNote" class="note">{{ current.reading.intentNote }}</p>

        <div class="row">
          <button class="btn" @click="emit('use', current.number)">把这个数填进上面的输入框</button>
          <span class="muted" v-if="current.demo.intent === 'midpoint'">这题的重点是正中时的末位为偶</span>
          <span class="muted" v-else-if="current.demo.intent === 'carry'">这题的重点是跨指数分界时格距变大</span>
        </div>
        <p class="why">{{ current.demo.why }}</p>
        <p class="why">
          当前档位：夹住 {{ current.number }} 的是 {{ current.reading.loLabel }} 和 {{ current.reading.hiLabel }}。
          换到另一档，这两个邻值和题目条件都会重算。
        </p>
      </div>

      <aside class="q-side">
        <h3>这道题的现场数据</h3>
        <dl>
          <dt>夹在两侧</dt>
          <dd class="mono">{{ current.reading.loLabel }} / {{ current.reading.hiLabel }}</dd>
          <dt>是否正中</dt>
          <dd>{{ current.reading.isMidpoint ? '正好在正中' : '不在正中' }}</dd>
          <dt>是否跨指数分界</dt>
          <dd>{{ current.reading.crossesExponent ? '跨了，两侧格距不同' : '没跨，两侧格距相同' }}</dd>
          <dt>三条规则是否分歧</dt>
          <dd>{{ current.reading.rulesDisagree ? '有分歧，值得对比' : '都落在同一个值' }}</dd>
          <dt>左 / 右末位</dt>
          <dd class="mono">{{ current.reading.loLastBit }} / {{ current.reading.hiLastBit }}</dd>
        </dl>
        <p class="side-hint">
          先别急着点揭晓。让学生自己判断：哪边更近、有没有正中、跨没跨分界。再看右侧这些数据核对。
        </p>
      </aside>
    </div>
  </section>
</template>

<style scoped>
.practice {
  margin-top: 2px;
}

.format-change {
  border: 1px solid var(--border);
  background: var(--orange-wash);
  border-radius: 10px;
  padding: 10px 14px;
  margin-bottom: 12px;
}

.format-change h3 {
  font-size: 14px;
}

.format-change ul {
  margin: 6px 0 4px;
  padding-left: 18px;
  font-size: 13px;
  color: var(--ink-2);
}

.format-change p {
  margin: 0;
  font-size: 12.5px;
  color: var(--muted);
}

.demo-strip {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
}

.demo-strip .warn {
  border-color: var(--series-2);
}

.step-body {
  display: grid;
  grid-template-columns: minmax(0, 1.6fr) minmax(0, 1fr);
  gap: 22px;
  margin-top: 14px;
}

@media (max-width: 780px) {
  .step-body {
    grid-template-columns: 1fr;
  }
}

.q-meta {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}

.warn-pill {
  border-color: var(--series-2);
  color: var(--series-2);
}

.q-title {
  margin: 8px 0 4px;
  font-size: 16px;
}

.q-prompt {
  margin: 0 0 12px;
  color: var(--ink-2);
  font-size: 14.5px;
}

.options {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-bottom: 12px;
}

.option {
  text-align: left;
  border: 1px solid var(--border);
  background: var(--surface-2);
  color: var(--ink);
  border-radius: 10px;
  padding: 9px 14px;
  font-size: 15px;
  cursor: pointer;
}

.option:hover:not(:disabled) {
  border-color: var(--baseline);
}

.option.on {
  border-color: var(--ink);
  box-shadow: inset 0 0 0 1px var(--ink);
}

.option.right {
  border-color: var(--good);
  background: rgba(12, 163, 12, 0.08);
}

.option.wrong {
  border-color: var(--critical);
  background: rgba(208, 59, 59, 0.08);
}

.option:disabled {
  cursor: default;
}

.answer {
  border-radius: 10px;
  padding: 10px 14px;
  margin-top: 12px;
  font-size: 13.5px;
}

.answer.ok {
  background: rgba(12, 163, 12, 0.08);
  border: 1px solid rgba(12, 163, 12, 0.35);
}

.answer.no {
  background: rgba(208, 59, 59, 0.06);
  border: 1px solid rgba(208, 59, 59, 0.3);
}

.answer-head {
  display: flex;
  gap: 12px;
  align-items: baseline;
  margin-bottom: 4px;
}

.answer p {
  margin: 0;
  color: var(--ink-2);
}

.why {
  margin: 10px 0 0;
  font-size: 12.5px;
  color: var(--muted);
}

.q-side {
  border-left: 1px solid var(--grid);
  padding-left: 20px;
}

@media (max-width: 780px) {
  .q-side {
    border-left: 0;
    padding-left: 0;
    border-top: 1px solid var(--grid);
    padding-top: 14px;
  }
}

.q-side dl {
  margin: 8px 0 0;
  display: grid;
  grid-template-columns: auto 1fr;
  gap: 4px 14px;
  font-size: 13px;
}

.q-side dt {
  color: var(--muted);
}

.q-side dd {
  margin: 0;
}

.side-hint {
  margin: 14px 0 0;
  font-size: 12.5px;
  color: var(--muted);
}
</style>
