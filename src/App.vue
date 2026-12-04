<script setup lang="ts">
import { computed, ref } from 'vue'
import ResistorStrip from './components/ResistorStrip.vue'
import {
  COLORS, COLOR_KEYS, ROLE_ZH,
  decode, fmtOhm, fmtRange, inRange, parseOhm, reverseLookup,
  type ColorCode, type Combo, type Reading,
} from './resistor'

const LABELS = ['①', '②', '③', '④', '⑤', '⑥']
const UNITS = ['Ω', 'kΩ', 'MΩ', 'GΩ']
const label = (id: number) => LABELS[id - 1] ?? String(id)

interface Band { id: number; color: ColorCode; candidates: ColorCode[] | null }
interface Guess { id: number; firstBandId: number; text: string; ohm: number | null }

// ---------- 练习条状态 ----------
const bandCount = ref(4)
const bands = ref<Band[]>([])
const selected = ref(0)
const answersHidden = ref(false)
const guesses = ref<Guess[]>([])
let guessSeq = 1

function makeBands(colors: ColorCode[]): Band[] {
  return colors.map((c, i) => ({ id: i + 1, color: c, candidates: null }))
}

/** 清空重做：恢复空白练习条，清掉猜测和筛选 */
function resetAll() {
  const def: Record<number, ColorCode[]> = {
    4: ['grey', 'grey', 'grey', 'grey'],
    5: ['grey', 'grey', 'grey', 'grey', 'grey'],
    6: ['grey', 'grey', 'grey', 'grey', 'grey', 'grey'],
  }
  bands.value = makeBands(def[bandCount.value])
  selected.value = 0
  guesses.value = []
  sieveBandId.value = null
  hypoText.value = ''
}

function setCount(n: number) {
  bandCount.value = n
  resetAll()
}

/** 掉头：数组倒序，环编号（id）跟着零件走 */
function flip() {
  bands.value = [...bands.value].reverse()
  selected.value = bands.value.length - 1 - selected.value
}

function setColor(c: ColorCode) {
  const b = bands.value[selected.value]
  b.color = c
  b.candidates = null // 改色后视为已确认，清掉不确定标记
}

// ---------- 两个方向的读法 ----------
const effectiveColors = computed(() => bands.value.map((b) => b.color))
const leftReading = computed(() => decode(effectiveColors.value))
const rightReading = computed(() => decode([...effectiveColors.value].reverse()))
const invalidPositions = computed(() =>
  leftReading.value.bands.map((b, i) => (b.valid ? -1 : i)).filter((i) => i >= 0),
)

function dirLabel(dir: 'L' | 'R'): string {
  const id = dir === 'L' ? bands.value[0]?.id : bands.value[bands.value.length - 1]?.id
  return dir === 'L' ? `从左往右读（环${label(id)}端起）` : `从右往左读（环${label(id)}端起）`
}

/** 某个读法下，按读的顺序列出每环对应的物理环编号 */
function bandIdsFor(dir: 'L' | 'R'): number[] {
  const ids = bands.value.map((b) => b.id)
  return dir === 'L' ? ids : ids.reverse()
}

// ---------- 第 3 节：不确定的环 + 假读数筛选 ----------
const sieveBandId = ref<number | null>(null)
const hypoText = ref('')
const hypoUnit = ref('Ω')

const sieveBand = computed(() => bands.value.find((b) => b.id === sieveBandId.value) ?? null)
const hypoOhm = computed(() => (hypoText.value.trim() ? parseOhm(hypoText.value, hypoUnit.value) : null))

function toggleCandidate(band: Band, c: ColorCode) {
  const cur = band.candidates ? [...band.candidates] : []
  const i = cur.indexOf(c)
  if (i >= 0) cur.splice(i, 1)
  else cur.push(c)
  band.candidates = cur.length > 0 ? cur : null
}

interface SieveRow { color: ColorCode; left: Reading; right: Reading }
const sieveRows = computed<SieveRow[]>(() => {
  const b = sieveBand.value
  if (!b || !b.candidates || b.candidates.length === 0) return []
  const pos = bands.value.indexOf(b)
  return b.candidates.map((c) => {
    const colors = [...effectiveColors.value]
    colors[pos] = c
    return { color: c, left: decode(colors), right: decode([...colors].reverse()) }
  })
})

const survivors = computed(() => {
  const g = hypoOhm.value
  if (g === null) return []
  return sieveRows.value.filter((r) => inRange(r.left, g) || inRange(r.right, g))
})

// ---------- 第 4 节：反查 ----------
const rlText = ref('4.7')
const rlUnit = ref('kΩ')
const rlTol = ref(1)
const rlCount = ref(4)
const rlResults = ref<Combo[]>([])
const rlRan = ref(false)

function runLookup() {
  const target = parseOhm(rlText.value, rlUnit.value)
  rlResults.value = target !== null && target > 0 ? reverseLookup(target, rlTol.value, rlCount.value) : []
  rlRan.value = true
}

/** 把反查到的组合直接摆到练习条上核对 */
function applyCombo(colors: ColorCode[]) {
  bandCount.value = colors.length
  bands.value = makeBands(colors)
  selected.value = 0
}

// ---------- 第 5 节：老师模式 ----------
const guessBandId = ref(1)
const guessText = ref('')
const guessUnit = ref('Ω')

function addGuess() {
  if (!guessText.value.trim()) return
  guesses.value.push({
    id: guessSeq++,
    firstBandId: guessBandId.value,
    text: `${guessText.value.trim()} ${guessUnit.value}`,
    ohm: parseOhm(guessText.value, guessUnit.value),
  })
  guessText.value = ''
}

function removeGuess(id: number) {
  guesses.value = guesses.value.filter((g) => g.id !== id)
}

/** 所有候选颜色组合（不确定的环展开），用于揭晓时判断哪些读法还成立 */
const combos = computed<ColorCode[][]>(() => {
  let out: ColorCode[][] = [[]]
  for (const b of bands.value) {
    const opts = b.candidates && b.candidates.length > 1 ? b.candidates : [b.color]
    const next: ColorCode[][] = []
    for (const acc of out) {
      for (const o of opts) {
        if (next.length < 2000) next.push([...acc, o])
      }
    }
    out = next
  }
  return out
})

/** 从环 firstBandId 那一端读起的颜色序列 */
function colorsFrom(combo: ColorCode[], firstBandId: number): ColorCode[] {
  return bands.value[0]?.id === firstBandId ? combo : [...combo].reverse()
}

/** 当前还能成立的读法（去重），揭晓时展示 */
const standingReadings = computed(() => {
  const seen = new Map<string, { dir: 'L' | 'R'; reading: Reading }>()
  for (const combo of combos.value) {
    for (const dir of ['L', 'R'] as const) {
      const r = decode(dir === 'L' ? combo : [...combo].reverse())
      if (!r.valid) continue
      const key = `${dir}|${r.value}|${r.tolerancePct}`
      if (!seen.has(key)) seen.set(key, { dir, reading: r })
    }
  }
  return [...seen.values()]
})

function guessVerdict(g: Guess): { ok: boolean; note: string } {
  if (g.ohm === null) return { ok: false, note: '数值无法解析' }
  for (const combo of combos.value) {
    const r = decode(colorsFrom(combo, g.firstBandId))
    if (inRange(r, g.ohm)) {
      return { ok: true, note: `成立：${fmtOhm(r.value!)} ±${r.tolerancePct}%（${fmtRange(r.range!)}）包含该值` }
    }
  }
  return { ok: false, note: '不成立：当前没有任何有效读法的误差范围包含该值' }
}

// ---------- 内置示例 ----------
function loadExample(which: 1 | 2) {
  guesses.value = []
  selected.value = 0
  if (which === 1) {
    // 两头都读得通：220Ω±2% 或 2.1kΩ±2%
    bandCount.value = 4
    bands.value = makeBands(['red', 'red', 'brown', 'red'])
    sieveBandId.value = null
    hypoText.value = ''
  } else {
    // 误差环褪色（蓝还是银？），标称值都是 100Ω，
    // 只有用假读数 105Ω 对照误差范围才能筛出答案
    bandCount.value = 4
    bands.value = makeBands(['brown', 'black', 'brown', 'blue'])
    bands.value[3].candidates = ['blue', 'silver']
    sieveBandId.value = 4
    hypoText.value = '105'
    hypoUnit.value = 'Ω'
  }
}

loadExample(1)
</script>

<template>
  <div class="page">
    <header>
      <h1>色环电阻读数演习</h1>
      <p class="sub">
        实验室旧电阻拿不准从哪头读？在这里摆一摆：两个方向都解一遍，看哪套读法站得住。
      </p>
    </header>

    <!-- 读法指南 -->
    <details class="panel guide">
      <summary>读法指南（点开展开）</summary>
      <ul>
        <li><b>四环</b>：第1、2位数字 → 倍率 → 误差。<b>五环</b>：第1、2、3位数字 → 倍率 → 误差。<b>六环</b>：在五环基础上加温度系数（ppm/K）。</li>
        <li>误差环常见金（±5%）、银（±10%）、棕（±1%）、红（±2%）等，通常离其它环稍远；但旧电阻间距未必可靠，<b>两头都要试</b>。</li>
        <li>首位数字不能是黑（0），金、银不能作数字环——一个方向里出现这些矛盾，这个方向就排除。</li>
        <li>两个方向都读得通时，用第 3 节输入大致假读数，对照各自的<b>误差范围</b>筛选。</li>
      </ul>
      <table class="ctable">
        <thead>
          <tr><th>颜色</th><th>数字</th><th>倍率</th><th>误差</th><th>温度系数</th></tr>
        </thead>
        <tbody>
          <tr v-for="c in COLOR_KEYS" :key="c">
            <td><span class="chip" :style="{ background: COLORS[c].hex }"></span>{{ COLORS[c].zh }}</td>
            <td>{{ COLORS[c].digit ?? '—' }}</td>
            <td>{{ COLORS[c].multiplier !== null ? '×' + COLORS[c].multiplier : '—' }}</td>
            <td>{{ COLORS[c].tolerance !== null ? '±' + COLORS[c].tolerance + '%' : '—' }}</td>
            <td>{{ COLORS[c].tempco !== null ? COLORS[c].tempco + ' ppm/K' : '—' }}</td>
          </tr>
        </tbody>
      </table>
    </details>

    <!-- 1. 练习条 -->
    <section class="panel">
      <h2>1 · 练习条</h2>
      <div class="toolbar">
        <label v-for="n in [4, 5, 6]" :key="n" class="radio">
          <input type="radio" :checked="bandCount === n" @change="setCount(n)" /> {{ n }} 环
        </label>
        <button @click="flip">⇄ 掉头再读</button>
        <button @click="loadExample(1)">示例一：两头都读得通</button>
        <button @click="loadExample(2)">示例二：靠误差范围筛</button>
        <button class="ghost" @click="resetAll">清空重做</button>
      </div>

      <ResistorStrip
        :bands="bands"
        :selected="selected"
        :invalid-positions="invalidPositions"
        @select="selected = $event"
      />
      <p class="hint">
        点击某一环选中它（蓝框），再用下面调色板改色。红框/✕ 表示该环在「从左往右」读法下无效。
        掉头后环编号（环①②③…）跟着零件走，不会重排。
      </p>
      <p class="hint" v-if="bands[selected]">
        当前选中：<b>环{{ label(bands[selected].id) }}</b>（左起第 {{ selected + 1 }} 位），颜色：{{ COLORS[bands[selected].color].zh }}
      </p>
      <div class="palette">
        <button
          v-for="c in COLOR_KEYS"
          :key="c"
          class="swatch"
          :style="{ background: COLORS[c].hex }"
          :title="COLORS[c].zh"
          @click="setColor(c)"
        >{{ COLORS[c].zh }}</button>
      </div>
    </section>

    <!-- 2. 两种读法 -->
    <section class="panel">
      <h2>2 · 两个方向都读一遍</h2>
      <div v-if="answersHidden" class="hidden-note">答案已被老师隐藏，请先在第 5 节记录你的猜测。</div>
      <div v-else class="readings">
        <div v-for="entry in [
            { dir: 'L' as const, r: leftReading },
            { dir: 'R' as const, r: rightReading },
          ]" :key="entry.dir" class="reading" :class="{ invalid: !entry.r.valid }">
          <h3>{{ dirLabel(entry.dir) }}</h3>
          <template v-if="entry.r.valid">
            <p class="value">
              {{ fmtOhm(entry.r.value!) }} ±{{ entry.r.tolerancePct }}%
            </p>
            <p>误差范围：{{ fmtRange(entry.r.range!) }}<span v-if="entry.r.tempco !== null">　温度系数：{{ entry.r.tempco }} ppm/K</span></p>
          </template>
          <p v-else class="invalid-tag">这个方向读不通</p>
          <ul class="bandlist">
            <li
              v-for="(be, i) in entry.r.bands"
              :key="i"
              :class="{ bad: !be.valid }"
            >
              环{{ label(bandIdsFor(entry.dir)[i]) }}（{{ COLORS[be.color].zh }} · {{ ROLE_ZH[be.role] }}）：{{ be.meaning }}
            </li>
          </ul>
        </div>
      </div>
    </section>

    <!-- 3. 不确定的环 -->
    <section class="panel">
      <h2>3 · 看不清的环 + 假读数筛选</h2>
      <div class="toolbar">
        <label>
          哪一环看不清：
          <select v-model="sieveBandId">
            <option :value="null">— 选择 —</option>
            <option v-for="(b, i) in bands" :key="b.id" :value="b.id">
              环{{ label(b.id) }}（左起第 {{ i + 1 }} 位）
            </option>
          </select>
        </label>
      </div>
      <template v-if="sieveBand">
        <p class="hint">勾选环{{ label(sieveBand.id) }}可能的几种颜色（条带上会以虚线框和 ? 标出）：</p>
        <div class="palette">
          <button
            v-for="c in COLOR_KEYS"
            :key="c"
            class="swatch"
            :class="{ on: sieveBand.candidates?.includes(c) }"
            :style="{ background: COLORS[c].hex }"
            @click="toggleCandidate(sieveBand, c)"
          >{{ COLORS[c].zh }}</button>
        </div>
      </template>
      <div class="toolbar">
        <label>
          大致假读数：
          <input v-model="hypoText" class="num" placeholder="如 105 或 4.7k" />
        </label>
        <select v-model="hypoUnit">
          <option v-for="u in UNITS" :key="u" :value="u">{{ u }}</option>
        </select>
        <span v-if="hypoText.trim() && hypoOhm !== null" class="hint">= {{ fmtOhm(hypoOhm) }}（不同单位统一换算后比较，范围临界按包含处理）</span>
        <span v-else-if="hypoText.trim()" class="bad-text">无法解析这个数值</span>
      </div>

      <table v-if="sieveRows.length" class="rtable">
        <thead>
          <tr><th>环{{ label(sieveBand!.id) }}取色</th><th>方向</th><th>读数</th><th>误差范围</th><th v-if="hypoOhm !== null">包含假读数？</th></tr>
        </thead>
        <tbody>
          <template v-for="row in sieveRows" :key="row.color">
            <tr v-for="d in [
                { name: dirLabel('L'), r: row.left },
                { name: dirLabel('R'), r: row.right },
              ]" :key="d.name">
              <td><span class="chip" :style="{ background: COLORS[row.color].hex }"></span>{{ COLORS[row.color].zh }}</td>
              <td>{{ d.name }}</td>
              <td v-if="d.r.valid">{{ fmtOhm(d.r.value!) }} ±{{ d.r.tolerancePct }}%</td>
              <td v-else class="bad-text" colspan="2">读不通（{{ d.r.bands.find(b => !b.valid)?.meaning }}）</td>
              <td v-if="d.r.valid">{{ fmtRange(d.r.range!) }}</td>
              <td v-if="hypoOhm !== null && d.r.valid" :class="inRange(d.r, hypoOhm) ? 'ok-text' : 'bad-text'">
                {{ inRange(d.r, hypoOhm) ? '✓ 包含' : '✗ 不含' }}
              </td>
            </tr>
          </template>
        </tbody>
      </table>
      <p v-if="hypoOhm !== null && sieveRows.length" class="conclusion">
        还能成立的候选：
        <b v-if="survivors.length">
          {{ survivors.map(s => COLORS[s.color].zh).join('、') }}
        </b>
        <b v-else class="bad-text">没有候选颜色的读法范围包含 {{ fmtOhm(hypoOhm) }}</b>
      </p>
    </section>

    <!-- 4. 反查 -->
    <section class="panel">
      <h2>4 · 从目标值反查色环</h2>
      <div class="toolbar">
        <label>目标值：<input v-model="rlText" class="num" /></label>
        <select v-model="rlUnit"><option v-for="u in UNITS" :key="u" :value="u">{{ u }}</option></select>
        <label>允许偏差 ±<input v-model.number="rlTol" type="number" min="0" step="0.1" class="tiny" />%</label>
        <label>
          环数：
          <select v-model.number="rlCount">
            <option :value="4">4</option><option :value="5">5</option><option :value="6">6</option>
          </select>
        </label>
        <button @click="runLookup">反查</button>
      </div>
      <table v-if="rlRan && rlResults.length" class="rtable">
        <thead>
          <tr><th>色环（从第1环起）</th><th>标称值</th><th>误差</th><th>偏差</th><th></th></tr>
        </thead>
        <tbody>
          <tr v-for="(c, i) in rlResults" :key="i">
            <td>
              <span v-for="(cc, j) in c.colors" :key="j" class="chip" :style="{ background: COLORS[cc].hex }" :title="COLORS[cc].zh"></span>
              <span class="hint"> {{ c.colors.map(cc => COLORS[cc].zh).join('-') }}</span>
            </td>
            <td>{{ fmtOhm(c.value) }}</td>
            <td>±{{ c.tolerancePct }}%</td>
            <td>{{ c.deviationPct.toFixed(3) }}%</td>
            <td><button class="ghost" @click="applyCombo(c.colors)">摆到练习条</button></td>
          </tr>
        </tbody>
      </table>
      <p v-else-if="rlRan" class="hint">没有找到偏差在 ±{{ rlTol }}% 以内的组合，试试放宽误差或换环数。</p>
    </section>

    <!-- 5. 老师模式 -->
    <section class="panel">
      <h2>5 · 老师模式</h2>
      <label class="radio">
        <input type="checkbox" v-model="answersHidden" /> 隐藏答案（第 2 节的读法先不显示）
      </label>

      <div class="toolbar">
        <label>
          我猜从
          <select v-model="guessBandId">
            <option v-for="b in bands" :key="b.id" :value="b.id">环{{ label(b.id) }}</option>
          </select>
          端读起，数值约
        </label>
        <input v-model="guessText" class="num" placeholder="如 220 或 2.1k" @keyup.enter="addGuess" />
        <select v-model="guessUnit"><option v-for="u in UNITS" :key="u" :value="u">{{ u }}</option></select>
        <button @click="addGuess">记录猜测</button>
      </div>

      <ul v-if="guesses.length" class="guesses">
        <li v-for="g in guesses" :key="g.id">
          从环{{ label(g.firstBandId) }}端读 → {{ g.text }}
          <template v-if="!answersHidden">
            <span :class="guessVerdict(g).ok ? 'ok-text' : 'bad-text'">
              {{ guessVerdict(g).ok ? '✓' : '✗' }} {{ guessVerdict(g).note }}
            </span>
          </template>
          <span v-else class="hint">（已保留，揭晓后判定）</span>
          <button class="ghost" @click="removeGuess(g.id)">删除</button>
        </li>
      </ul>
      <p class="hint">猜测按环编号记录，掉头后仍然对应同一根物理环。揭晓时会按当前所有候选颜色组合判断哪些读法还成立。</p>

      <div v-if="!answersHidden">
        <h3>当前还能成立的读法</h3>
        <ul v-if="standingReadings.length" class="bandlist">
          <li v-for="(s, i) in standingReadings" :key="i">
            {{ dirLabel(s.dir) }}：{{ fmtOhm(s.reading.value!) }} ±{{ s.reading.tolerancePct }}%（{{ fmtRange(s.reading.range!) }}）
          </li>
        </ul>
        <p v-else class="bad-text">当前颜色组合两个方向都读不通。</p>
      </div>
    </section>
  </div>
</template>
