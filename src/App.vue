<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import {
  FORMATS,
  FormatId,
  getFormat,
  formatFacts,
  zerosInfo,
  StoredCode,
  codeLabel,
} from './lib/format'
import { parseDecimal, Ratio, formatRatio, ratioToDecimal } from './lib/rational'
import { RULES, RuleId, neighborsOf, roundChoice, NeighborInfo, compareInCell, Choice } from './lib/rounding'
import { localWindow } from './lib/axis'
import NumberLine from './components/NumberLine.vue'
import BitFields from './components/BitFields.vue'
import ReversePanel from './components/ReversePanel.vue'
import PracticeSection from './components/PracticeSection.vue'


const fmtId = ref<FormatId>('A')
const fmt = computed(() => getFormat(fmtId.value))
const facts = computed(() => formatFacts(fmt.value))

interface InputState {
  text: string
  parsed: ReturnType<typeof parseDecimal> | null
  error: string
}

const inputs = ref<InputState[]>([
  { text: '0.1', parsed: parseDecimal('0.1'), error: '' },
  { text: '0.1001', parsed: parseDecimal('0.1001'), error: '' },
])

const ruleId = ref<RuleId>('nearest')
const rule = computed(() => RULES.find((r) => r.id === ruleId.value)!)

function syncInput(i: number) {
  const st = inputs.value[i]!
  try {
    st.parsed = parseDecimal(st.text)
    st.error = ''
  } catch (e) {
    st.parsed = null
    st.error = (e as Error).message
  }
}

watch(
  () => inputs.value.map((s) => s.text),
  (_, old) => {
    for (let i = 0; i < inputs.value.length; i++) {
      if (old && old[i] !== inputs.value[i]!.text) syncInput(i)
    }
  },
)

const activeInput = ref(0)

interface Slot {
  state: InputState
  n: NeighborInfo
  choice: Choice
  win: ReturnType<typeof localWindow>
  allChoices: Choice[]
  exactLabel: string | null
  overflow: boolean
}

const slots = computed<(Slot | null)[]>(() =>
  inputs.value.map((st) => {
    if (!st.parsed) return null
    const value = st.parsed.value
    const n = neighborsOf(fmt.value, value)
    const choice = roundChoice(fmt.value, value, ruleId.value, n)
    return {
      state: st,
      n,
      choice,
      win: localWindow(fmt.value, value, n.lo, n.hi, 3),
      allChoices: RULES.map((r) => roundChoice(fmt.value, value, r.id, n)),
      exactLabel: n.exact ? codeLabel(n.exact) : null,
      overflow: n.overflow,
    }
  }),
)

const primary = computed(() => slots.value[activeInput.value] ?? slots.value[0] ?? null)

const chosenCode = computed<StoredCode | null>(() => primary.value?.choice.chosen ?? null)

const cellComparison = computed(() => {
  // 按当前规则比较：两组输入落到同一个存储值时，各自用原始精确输入算误差
  const items = slots.value
    .filter((s): s is Slot => !!s)
    .map((s) => ({
      text: s.state.text,
      value: s.state.parsed!.value,
      choice: s.allChoices.find((c) => c.rule === ruleId.value) ?? s.allChoices[0]!,
    }))
  return compareInCell(fmt.value, items)
})

interface ChoiceRecord {
  at: string
  fmt: string
  input: string
  rule: string
  chosen: string
  cause: string
  reason: string
  error: string
}

const history = ref<ChoiceRecord[]>([])

function recordChoice(slot: Slot) {
  const pick = slot.choice
  const rec: ChoiceRecord = {
    at: new Date().toLocaleTimeString('zh-CN', { hour12: false }),
    fmt: fmt.value.id,
    input: slot.state.text,
    rule: rule.value.name,
    chosen: codeLabel(pick.chosen),
    cause: pick.cause,
    reason: pick.reason,
    error: pick.errorText,
  }
  const last = history.value[0]
  if (
    last &&
    last.fmt === rec.fmt &&
    last.input === rec.input &&
    last.rule === rec.rule &&
    last.chosen === rec.chosen
  ) {
    // 同样的组合不重复记
    return
  }
  history.value.unshift(rec)
  if (history.value.length > 6) history.value.pop()
}

function usePreset(p: string) {
  inputs.value[activeInput.value]!.text = p
  syncInput(activeInput.value)
}

function activateInput(i: number) {
  activeInput.value = i
}

function setRule(id: RuleId) {
  ruleId.value = id
  if (primary.value) recordChoice(primary.value)
}

watch(
  () => [fmt.value.id, primary.value?.state.text, ruleId.value],
  () => {
    if (primary.value) recordChoice(primary.value)
  },
  { immediate: true },
)

const inverseCode = ref<StoredCode | null>(null)
const pickedField = ref<'sign' | 'exponent' | 'fraction' | null>(null)

function pickField(field: 'sign' | 'exponent' | 'fraction') {
  pickedField.value = field
  if (chosenCode.value) inverseCode.value = chosenCode.value
}
const inverseValue = computed(() => inverseCode.value?.value ?? null)

const inverseSlot = computed(() => {
  if (!inverseValue.value) return null
  const n = neighborsOf(fmt.value, inverseValue.value)
  return {
    n,
    win: localWindow(fmt.value, inverseValue.value, n.lo, n.hi, 2),
    chosen: n.exact ?? n.lo,
  }
})

function useAsInverse(c: StoredCode | null) {
  inverseCode.value = c
}

// 反查面板一开始就跟着当前选中值，省得学生先点一下才看见小图
watch(
  chosenCode,
  (c) => {
    if (!inverseCode.value || inverseCode.value.kind === 'zero') inverseCode.value = c
  },
  { immediate: true },
)

function jumpToRat(r: Ratio) {
  inputs.value[activeInput.value]!.text = formatRatio(r)
  syncInput(activeInput.value)
}

const zeroNote = computed(() => zerosInfo(fmt.value))

</script>

<template>
  <div class="page">
    <header class="head">
      <div>
        <h1>一个数，被夹在两个能存的值之间</h1>
        <p class="sub">
          课堂用的二进制数格式：符号 1 位、指数字段一截、有效位一截。输入保留有限位小数的十进制文本，
          页面用精确分数去夹它，不先变 double。
        </p>
      </div>
      <div class="seg fmt-seg">
        <button
          v-for="f in FORMATS"
          :key="f.id"
          :class="{ on: fmtId === f.id }"
          @click="fmtId = f.id; inverseCode = null"
        >
          {{ f.name }}
          <small>{{ f.tagline }}</small>
        </button>
      </div>
    </header>

    <section class="card fmt-card">
      <div class="card-head">
        <h2>这一档能装什么</h2>
        <span class="pill">{{ facts.bits }} 位 · 偏置 {{ fmt.bias }}</span>
      </div>
      <div class="fact-grid">
        <div class="fact">
          <span class="muted">指数字段</span>
          <div class="mono">{{ fmt.expBits }} 位，原始值 0…{{ facts.rawExpMax }}</div>
          <small>真实指数 = 原始值 − {{ fmt.bias }}，正规数取 {{ fmt.emin }}…{{ fmt.emax }}</small>
        </div>
        <div class="fact">
          <span class="muted">有效位</span>
          <div class="mono">{{ fmt.fracBits }} 位小数 + 隐藏的 1</div>
          <small>非正规数没有隐藏 1，格距一路铺到零</small>
        </div>
        <div class="fact">
          <span class="muted">最大可存值</span>
          <div class="mono">{{ facts.max }}</div>
          <small>最大处的格距是 {{ facts.ulpAtMax }}</small>
        </div>
        <div class="fact">
          <span class="muted">最小正规 / 最小非正规</span>
          <div class="mono">{{ facts.minNormal }} / {{ facts.minSubnormal }}</div>
          <small>再小就只能靠非正规数一格一格挪</small>
        </div>
      </div>
      <div class="rule-notes">
        <div class="note-block">
          <h3>正常数</h3>
          <p>
            指数原始值 1…{{ facts.rawExpMax - 1 }}，有效位任意。数值 = ±1.有效位 × 2^真实指数。
            同一指数段里格距固定，换一段就跳一档——这是数轴上能看见的台阶。
          </p>
        </div>
        <div class="note-block">
          <h3>零</h3>
          <p>{{ zeroNote }}</p>
        </div>
        <div class="note-block">
          <h3>超出范围</h3>
          <p>
            ±{{ facts.max }} 之外不可表示。本页把指数原始值全 1（{{ facts.rawExpMax }}）留作越界信号而不是一个数，
            越界的输入三条规则都会落到同号最大值上，并在数轴和结果里标出来。
            贴着零的一侧，小于 {{ facts.minSubnormal }} 的一半就归到零。
          </p>
        </div>
      </div>
    </section>

    <div class="cols">
      <div class="stack">
        <section class="card">
          <div class="card-head">
            <h2>输入有限的十进制文本</h2>
            <div class="row">
              <button class="chip" :class="{ on: activeInput === 0 }" @click="activateInput(0)">第一组</button>
              <button class="chip" :class="{ on: activeInput === 1 }" @click="activateInput(1)">第二组</button>
            </div>
          </div>
          <div class="inputs">
            <div
              v-for="(st, i) in inputs"
              :key="i"
              class="input-row"
              :class="{ active: activeInput === i }"
              @focusin="activateInput(i)"
            >
              <label>
                <span class="muted">第 {{ i + 1 }} 组</span>
                <input type="text" v-model="st.text" spellcheck="false" autocomplete="off" />
              </label>
              <div v-if="st.parsed" class="exact-line">
                <span class="mono">精确值 {{ ratioToDecimal(st.parsed.value) }}</span>
                <span class="muted">· 参与计算的分数 {{ st.parsed.value.n }}/{{ st.parsed.value.d }}</span>
                <span class="tag-good">未先舍入</span>
              </div>
              <div v-else class="err">{{ st.error }}</div>
            </div>
          </div>
          <div class="row presets">
            <span class="muted">样例：</span>
            <button
              v-for="p in ['0.1', '0.109375', '-0.109375', '0.2495', '0.02', '0.5', '-1.3', '31.5', '1e-5']"
              :key="p"
              class="chip"
              @click="usePreset(p)"
            >{{ p }}</button>
          </div>
        </section>

        <section v-if="primary" class="card">
          <div class="card-head">
            <h2>被夹在哪里</h2>
            <span class="pill">
              {{ slots.filter((s) => s).length }} 组输入 · 精确分数运算
            </span>
          </div>
          <NumberLine
            :fmt="fmt"
            :win="primary.win"
            :value="primary.state.parsed!.value"
            :lo="primary.n.lo"
            :hi="primary.n.hi"
            :exact="primary.n.exact"
            :chosen="primary.choice.chosen"
            :overflow="primary.overflow"
            :near-zero="primary.n.nearZero"
            :gap-lo="primary.n.gapLo"
            :gap-hi="primary.n.gapHi"
            :crosses="primary.n.crossesBoundary"
          />
          <div class="readout">
            <div class="readout-item">
              <span class="muted">左侧邻值</span>
              <div class="mono">{{ codeLabel(primary.n.lo) }}</div>
            </div>
            <div class="readout-item">
              <span class="muted">右侧邻值</span>
              <div class="mono">{{ codeLabel(primary.n.hi) }}</div>
            </div>
            <div class="readout-item">
              <span class="muted">两侧距离</span>
              <div class="mono">{{ formatRatio(primary.n.distLo) }} / {{ formatRatio(primary.n.distHi) }}</div>
            </div>
            <div class="readout-item grow">
              <span class="muted">当下规则选中</span>
              <div class="mono chosen">{{ codeLabel(primary.choice.chosen) }}</div>
            </div>
          </div>
          <p class="note">{{ primary.choice.reason }}</p>
          <p v-if="primary.overflow" class="err">
            这组输入超出了本档最大可存值 {{ facts.max }}，只会被记成 {{ codeLabel(primary.choice.chosen) }}。
          </p>
        </section>

        <section class="card">
          <div class="card-head">
            <h2>三种规则并排看</h2>
            <div class="seg">
              <button
                v-for="r in RULES"
                :key="r.id"
                :class="{ on: ruleId === r.id }"
                @click="setRule(r.id)"
              >{{ r.name }}</button>
            </div>
          </div>
          <p class="sub rule-note">{{ rule.note }}</p>
          <table v-if="primary" class="grid">
            <thead>
              <tr>
                <th>规则</th>
                <th>选中</th>
                <th>为什么</th>
                <th>误差</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="c in primary.allChoices" :key="c.rule" :class="{ picked: c.rule === ruleId }">
                <td>
                  <span class="swatch" :class="c.rule === ruleId ? 'blue' : ''"></span>
                  {{ RULES.find((r) => r.id === c.rule)!.name }}
                </td>
                <td class="num">
                  {{ codeLabel(c.chosen) }}
                  <span v-if="c.rule === ruleId" class="pill picked-pill">当前</span>
                </td>
                <td class="reason">{{ c.reason }}</td>
                <td class="num">{{ c.errorText }}</td>
              </tr>
            </tbody>
          </table>

          <div class="history">
            <div class="history-head">
              <h3>选择记录</h3>
              <span class="muted">每次换输入、换规则或换档位都会留一条，选中值和原因不丢</span>
            </div>
            <table v-if="history.length" class="grid compact">
              <thead>
                <tr>
                  <th>时间</th>
                  <th>格式</th>
                  <th>输入</th>
                  <th>规则</th>
                  <th>选中</th>
                  <th>原因</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="(h, i) in history" :key="i">
                  <td class="num">{{ h.at }}</td>
                  <td><span class="pill">{{ h.fmt }}</span></td>
                  <td class="num">{{ h.input }}</td>
                  <td>{{ h.rule }}</td>
                  <td class="num">{{ h.chosen }}</td>
                  <td class="reason">{{ h.reason }}</td>
                </tr>
              </tbody>
            </table>
            <p v-else class="muted">还没有记录。</p>
          </div>
        </section>

        <section v-if="cellComparison" class="card cell-card">
          <div class="card-head">
            <h2>两组输入落进了同一格</h2>
            <span class="pill mono">按"{{ rule.name }}" · 同一存储值 {{ codeLabel(cellComparison.chosen) }}</span>
          </div>
          <p class="sub">
            别看它们在这里撞在一起，两个十进制文本各自的舍入误差不一样——因为比较用的是原始输入，
            不是先被舍成同一个数再比。
          </p>
          <table class="grid">
            <thead>
              <tr>
                <th>输入文本</th>
                <th>精确值</th>
                <th>当前规则落点</th>
                <th>与落点的误差</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="e in cellComparison.entries" :key="e.text">
                <td class="num">{{ e.text }}</td>
                <td class="num">{{ e.valueText }}</td>
                <td class="num">{{ codeLabel(cellComparison.chosen) }}</td>
                <td class="num">{{ e.errorText }}</td>
                <td>
                  <span v-if="e.isExact" class="tag-good">本身就能存</span>
                  <span v-else-if="cellComparison.worse === e.text" class="tag-bad">误差更大</span>
                  <span v-else class="muted">误差较小</span>
                </td>
              </tr>
            </tbody>
          </table>
        </section>
        <section v-else class="card">
          <div class="card-head">
            <h2>两组输入的对比</h2>
          </div>
          <p class="sub">
            让两组十进制文本在"就近取"下落到同一个可存储值，这里会并排列出各自的误差；
            输入先作为精确分数保存，不会被提前舍入。
          </p>
        </section>
      </div>

      <div class="stack">
        <section class="card">
          <div class="card-head">
            <h2>符号 / 指数 / 有效位</h2>
            <button class="chip" @click="useAsInverse(chosenCode)">用当前选中值反查</button>
          </div>
          <BitFields
            :fmt="fmt"
            :code="chosenCode"
            :highlight="pickedField"
            clickable
            hint="点任一字段，就把它带进下面的按位反查，再一格一格改指数和有效位。"
            @pick="pickField"
          />
          <p v-if="chosenCode" class="sub">
            当前选中的存储值拆成三段；点字段可以直接带到下面的按位反查。
          </p>
        </section>

        <section class="card">
          <div class="card-head">
            <h2>按位反查</h2>
            <span v-if="inverseCode" class="pill mono">{{ codeLabel(inverseCode) }}</span>
          </div>
          <ReversePanel :fmt="fmt" :code="inverseCode" @update="(c) => (inverseCode = c)" />
          <NumberLine
            v-if="inverseSlot"
            :fmt="fmt"
            :win="inverseSlot.win"
            :value="inverseValue!"
            :lo="inverseSlot.n.lo"
            :hi="inverseSlot.n.hi"
            :exact="inverseSlot.n.exact"
            :chosen="inverseCode"
            :overflow="false"
            :near-zero="inverseSlot.n.nearZero"
            :gap-lo="inverseSlot.n.gapLo"
            :gap-hi="inverseSlot.n.gapHi"
            :crosses="inverseSlot.n.crossesBoundary"
          />
          <div v-if="inverseValue" class="row">
            <button class="btn" @click="jumpToRat(inverseValue)">把 {{ codeLabel(inverseCode!) }} 填进当前输入组</button>
          </div>
        </section>
      </div>
    </div>

    <PracticeSection :fmt="fmt" :fmt-id="fmtId" :inputs="inputs" @use="usePreset" />

    <footer class="foot muted">
      <p>
        数值、邻值、误差和中点判定全部用精确有理数（BigInt 分子分母）计算；展示的十进制展开是精确值，不经过浮点数。
        存储值都是二进分数，十进制展开有限，所以不会出现被截断的“看起来差不多”的数。
      </p>
    </footer>
  </div>
</template>

<style scoped>
.page {
  display: flex;
  flex-direction: column;
  gap: 18px;
}

.head {
  display: flex;
  justify-content: space-between;
  align-items: flex-end;
  gap: 18px;
  flex-wrap: wrap;
}

.head p {
  margin: 6px 0 0;
  max-width: 680px;
}

.fmt-seg {
  flex-direction: column;
  border-radius: 12px;
}

.fmt-seg button {
  border-right: 0;
  border-bottom: 1px solid var(--border);
  text-align: left;
  padding: 8px 16px;
}

.fmt-seg button:last-child {
  border-bottom: 0;
}

.fact-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(190px, 1fr));
  gap: 10px;
}

.fact {
  background: var(--surface-2);
  border-radius: 10px;
  padding: 9px 12px;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.fact span {
  font-size: 11.5px;
}

.fact div {
  font-size: 15px;
  font-weight: 600;
}

.fact small {
  font-size: 11.5px;
  color: var(--muted);
}

.rule-notes {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(240px, 1fr));
  gap: 12px;
  margin-top: 14px;
}

.note-block h3 {
  margin-bottom: 4px;
}

.note-block p {
  margin: 0;
  font-size: 13.5px;
  color: var(--ink-2);
}

.inputs {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.input-row {
  display: flex;
  flex-direction: column;
  gap: 4px;
  border-left: 3px solid transparent;
  padding-left: 10px;
}

.input-row.active {
  border-left-color: var(--series-1);
}

.input-row label {
  display: grid;
  grid-template-columns: 58px 1fr;
  align-items: center;
  gap: 8px;
}

.exact-line {
  display: flex;
  gap: 10px;
  flex-wrap: wrap;
  font-size: 12px;
}

.presets {
  margin-top: 12px;
}

.readout {
  display: flex;
  gap: 22px;
  flex-wrap: wrap;
  margin-top: 6px;
  padding-top: 12px;
  border-top: 1px solid var(--grid);
}

.readout-item {
  display: flex;
  flex-direction: column;
  gap: 1px;
}

.readout-item span {
  font-size: 11.5px;
}

.readout-item div {
  font-size: 16px;
}

.readout-item.grow {
  margin-left: auto;
  text-align: right;
}

.chosen {
  color: var(--series-1);
}

.rule-note {
  margin: 0 0 10px;
}

.picked {
  background: var(--accent-wash);
}

.picked-pill {
  margin-left: 6px;
  font-size: 10px;
  padding: 1px 7px;
}

.reason {
  color: var(--ink-2);
  font-size: 13px;
}

.history {
  margin-top: 18px;
  padding-top: 12px;
  border-top: 1px solid var(--grid);
}

.history-head {
  display: flex;
  align-items: baseline;
  gap: 10px;
  flex-wrap: wrap;
  margin-bottom: 8px;
}

.history-head span {
  font-size: 12px;
}

.compact td,
.compact th {
  padding: 5px 8px;
  font-size: 12.5px;
}

.cell-card .card-head h2 {
  color: var(--ink);
}

.foot {
  margin-top: 8px;
  font-size: 12.5px;
}
</style>
