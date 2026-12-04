<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import samples from './data/samples.json'
import {
  analyze,
  covers,
  diffClusterFonts,
  formatRanges,
  cpLabel,
  type Analysis,
  type FontSpec,
  type Manifest,
} from './lib/relay'
import { loadFonts, type FontStatus, type SimOptions } from './lib/loader'
import StackEditor, { type StackEntry } from './components/StackEditor.vue'
import PreviewPane from './components/PreviewPane.vue'

interface StackConfig {
  name: string
  entries: StackEntry[]
}

interface Snapshot {
  version: 1
  exportedAt: string
  text: string
  weight: number
  stacks: StackConfig[]
  analysis: {
    clusterFonts: string[]
    segments: { fontId: string; text: string }[]
    systemCount: number
  }[]
}

// ---------- 基础状态 ----------
const manifest = ref<FontSpec[]>([])
const text = ref(samples[0].text)
const sampleId = ref(samples[0].id)
const weight = ref(400)
const stacks = ref<StackConfig[]>([
  {
    name: '方案 A（拉丁 → 数学 → 汉字）',
    entries: [
      { fontId: 'relay-sans', enabled: true },
      { fontId: 'relay-math', enabled: true },
      { fontId: 'relay-han', enabled: true },
    ],
  },
  {
    name: '方案 B（去掉数学字体）',
    entries: [
      { fontId: 'relay-sans', enabled: true },
      { fontId: 'relay-math', enabled: false },
      { fontId: 'relay-han', enabled: true },
    ],
  },
])
const statuses = ref<Record<string, FontStatus>>({})
const sim = ref<Record<string, SimOptions>>({})
const selected = ref<{ stack: number; ci: number } | null>(null)
const changedClusters = ref<Set<number>[]>([new Set(), new Set()])
const changedLines = ref<Set<number>[]>([new Set(), new Set()])
const logs = ref<{ time: string; text: string }[]>([])
const imported = ref<Snapshot | null>(null)

const fontById = (id: string) => manifest.value.find((f) => f.id === id)
const fontName = (id: string) => (id === 'system' ? '系统字体（未分析）' : fontById(id)?.family ?? id)

function log(msg: string) {
  logs.value.unshift({ time: new Date().toLocaleTimeString(), text: msg })
  if (logs.value.length > 60) logs.value.length = 60
}

// ---------- 接力分析 ----------
const effectiveFonts = (s: StackConfig): FontSpec[] =>
  s.entries
    .filter((e) => e.enabled && statuses.value[e.fontId] === 'loaded')
    .map((e) => fontById(e.fontId))
    .filter((f): f is FontSpec => !!f)

const analyses = computed<Analysis[]>(() => stacks.value.map((s) => analyze(text.value, effectiveFonts(s))))

const cssFamily = (s: StackConfig) =>
  s.entries
    .filter((e) => e.enabled)
    .map((e) => `"${fontById(e.fontId)?.family ?? e.fontId}"`)
    .concat('sans-serif')
    .join(', ')

// ---------- 变化检测（受影响片段） ----------
let suppressDiff = false
let lastTextEdit = 0

watch(text, () => {
  suppressDiff = true
  lastTextEdit = Date.now()
  selected.value = null
})

watch(analyses, (next, prev) => {
  if (suppressDiff) {
    suppressDiff = false
    changedClusters.value = [new Set(), new Set()]
    changedLines.value = [new Set(), new Set()]
    return
  }
  const sets: Set<number>[] = []
  next.forEach((a, i) => {
    const changed = diffClusterFonts(prev?.[i] ?? null, a)
    sets.push(changed)
    if (changed.size > 0) {
      // 把连续变化的簇归并成片段，便于阅读
      const runs: string[] = []
      let run: number[] = []
      const flush = () => {
        if (!run.length) return
        const t = run.map((ci) => a.clusters[ci]?.text ?? '').join('')
        const from = fontName(prev?.[i]?.clusters[run[0]]?.fontId ?? 'system')
        const to = fontName(a.clusters[run[0]]?.fontId ?? 'system')
        runs.push(`「${t.length > 12 ? t.slice(0, 12) + '…' : t}」${from} → ${to}`)
        run = []
      }
      for (const ci of [...changed].sort((x, y) => x - y)) {
        if (run.length && ci !== run[run.length - 1] + 1) flush()
        run.push(ci)
      }
      flush()
      log(`${stacks.value[i].name}：${changed.size} 个字符的字体归属变化 —— ${runs.slice(0, 4).join('；')}${runs.length > 4 ? ` 等 ${runs.length} 段` : ''}`)
    }
  })
  changedClusters.value = sets
})

// ---------- 行变化检测 ----------
const prevLines: (string[] | null)[] = [null, null]

function onLines(stackIdx: number, lines: string[]) {
  const prev = prevLines[stackIdx]
  prevLines[stackIdx] = lines
  if (!prev || Date.now() - lastTextEdit < 600) {
    changedLines.value[stackIdx] = new Set()
    return
  }
  const changed = new Set<number>()
  const n = Math.max(prev.length, lines.length)
  for (let i = 0; i < n; i++) if (prev[i] !== lines[i]) changed.add(i)
  changedLines.value[stackIdx] = changed
  if (changed.size > 0) {
    const nums = [...changed].map((i) => i + 1).join('、')
    log(`${stacks.value[stackIdx].name}：行数 ${prev.length} → ${lines.length}，第 ${nums} 行内容变化`)
  }
}

// ---------- 字体加载（含模拟延迟/失败与竞态防护） ----------
let runId = 0

async function reload(cause: string) {
  const id = ++runId
  const st: Record<string, FontStatus> = {}
  for (const f of manifest.value) st[f.id] = 'pending'
  statuses.value = st
  log(`${cause}：开始加载，文本先按回退字体临时排版`)
  await loadFonts(
    manifest.value,
    weight.value,
    sim.value,
    () => id === runId, // 竞态防护：已有更新的运行时，丢弃本次迟到结果
    (fontId, status) => {
      statuses.value = { ...statuses.value, [fontId]: status }
      if (status === 'failed') log(`${fontName(fontId)} 加载失败，其字符改由后续字体/系统字体承接`)
    },
  )
  if (id === runId) log(`${cause}：加载结束`)
}

watch(weight, (w, old) => {
  if (manifest.value.length) reload(`切换字重 ${old} → ${w}`)
})

// ---------- 栈操作 ----------
function move(si: number, idx: number, dir: -1 | 1) {
  const es = [...stacks.value[si].entries]
  const [e] = es.splice(idx, 1)
  es.splice(idx + dir, 0, e)
  stacks.value[si] = { ...stacks.value[si], entries: es }
  stacks.value = [...stacks.value]
  log(`${stacks.value[si].name}：调整字体顺序`)
}
function toggle(si: number, idx: number) {
  const es = stacks.value[si].entries.map((e, i) => (i === idx ? { ...e, enabled: !e.enabled } : e))
  stacks.value[si] = { ...stacks.value[si], entries: es }
  stacks.value = [...stacks.value]
  const e = es[idx]
  log(`${stacks.value[si].name}：${e.enabled ? '启用' : '停用'} ${fontName(e.fontId)}`)
}

// ---------- 导出 / 导入 / 对照 ----------
function exportSnapshot() {
  const snap: Snapshot = {
    version: 1,
    exportedAt: new Date().toISOString(),
    text: text.value,
    weight: weight.value,
    stacks: stacks.value,
    analysis: analyses.value.map((a) => ({
      clusterFonts: a.clusters.map((c) => c.fontId),
      segments: a.segments.map((s) => ({ fontId: s.fontId, text: s.text })),
      systemCount: a.systemCount,
    })),
  }
  const blob = new Blob([JSON.stringify(snap, null, 2)], { type: 'application/json' })
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob)
  a.download = `font-relay-${Date.now()}.json`
  a.click()
  URL.revokeObjectURL(a.href)
  log('已导出当前配置与覆盖检查结果')
}

const fileInput = ref<HTMLInputElement>()

async function importSnapshot(ev: Event) {
  const file = (ev.target as HTMLInputElement).files?.[0]
  if (!file) return
  try {
    const snap = JSON.parse(await file.text()) as Snapshot
    if (snap.version !== 1 || !Array.isArray(snap.stacks) || typeof snap.text !== 'string') {
      throw new Error('格式不正确')
    }
    suppressDiff = true
    text.value = snap.text
    sampleId.value = ''
    weight.value = snap.weight === 700 ? 700 : 400
    stacks.value = snap.stacks.map((s, i) => ({
      name: s.name || `方案 ${i + 1}`,
      entries: s.entries.filter((e) => fontById(e.fontId)),
    }))
    imported.value = snap
    log(`已导入 ${snap.exportedAt} 的快照，下方给出与当前解析的对照`)
  } catch (e) {
    log(`导入失败：${e instanceof Error ? e.message : String(e)}`)
  } finally {
    ;(ev.target as HTMLInputElement).value = ''
  }
}

/** 导入快照与当前解析的逐簇对照（仅例文一致时有效） */
const comparison = computed(() => {
  const snap = imported.value
  if (!snap) return null
  if (snap.text !== text.value) return { stale: true as const, stacks: [] }
  return {
    stale: false as const,
    stacks: snap.analysis.map((sa, i) => {
      const cur = analyses.value[i]
      const diffs: { ci: number; ch: string; was: string; now: string }[] = []
      const n = Math.max(sa.clusterFonts.length, cur?.clusters.length ?? 0)
      for (let ci = 0; ci < n; ci++) {
        const was = sa.clusterFonts[ci] ?? 'system'
        const now = cur?.clusters[ci]?.fontId ?? 'system'
        if (was !== now) diffs.push({ ci, ch: cur?.clusters[ci]?.text ?? snap.text[ci] ?? '?', was, now })
      }
      return { name: stacks.value[i]?.name ?? `方案 ${i + 1}`, diffs }
    }),
  }
})

// ---------- 选中字详情 ----------
const selectedCluster = computed(() => {
  if (!selected.value) return null
  return analyses.value[selected.value.stack]?.clusters[selected.value.ci] ?? null
})

// ---------- 初始化 ----------
watch(sampleId, (id) => {
  const s = samples.find((x) => x.id === id)
  if (s) text.value = s.text
})

onMounted(async () => {
  const res = await fetch('/fonts/fonts.json')
  const mf = (await res.json()) as Manifest
  manifest.value = mf.fonts
  const s: Record<string, SimOptions> = {}
  for (const f of mf.fonts) s[f.id] = { delayMs: 0, fail: false }
  sim.value = s
  await reload('初始加载')
})
</script>

<template>
  <div class="page">
    <header>
      <h1>字体接力实验室</h1>
      <p>
        同一例文并排套用两套字体顺序，预览即浏览器真实排版；底色标记每个字素簇实际由哪套示例字体绘制，
        灰色斜纹表示落到了<strong>未分析的系统字体</strong>（不同设备上字形可能不同）。紫色点状下划线表示该簇内部
        （如 基字+组合音标）由不同字体拼接。分析按码点覆盖近似浏览器行为。
      </p>
    </header>

    <section class="panel">
      <div class="row">
        <label>
          例文
          <select v-model="sampleId">
            <option v-for="s in samples" :key="s.id" :value="s.id">{{ s.label }}</option>
          </select>
        </label>
        <label>
          字重
          <label class="inline"><input type="radio" v-model.number="weight" :value="400" /> 400</label>
          <label class="inline"><input type="radio" v-model.number="weight" :value="700" /> 700</label>
        </label>
      </div>
      <textarea v-model="text" rows="3" spellcheck="false"></textarea>
    </section>

    <section class="panel">
      <h2>加载模拟</h2>
      <div class="row wrap">
        <div v-for="f in manifest" :key="f.id" class="sim-item">
          <span class="dot" :style="{ background: f.color }"></span>
          <span>{{ f.family }}</span>
          <select v-model.number="sim[f.id].delayMs">
            <option :value="0">立即</option>
            <option :value="400">晚 0.4s</option>
            <option :value="1200">晚 1.2s</option>
            <option :value="2500">晚 2.5s</option>
          </select>
          <label class="inline"><input type="checkbox" v-model="sim[f.id].fail" /> 模拟失败</label>
        </div>
        <button class="primary" @click="reload('模拟重新加载')">↻ 模拟重新加载</button>
      </div>
      <p class="hint">重新加载期间文本先按回退字体临时排版，每套字体就绪/失败时即时更新；快速连续操作时，先发出的加载结果会被丢弃，不会覆盖后选的配置。</p>
      <div class="row">
        <button @click="exportSnapshot">导出快照（顺序+例文+覆盖检查）</button>
        <button @click="fileInput?.click()">导入快照对照</button>
        <input ref="fileInput" type="file" accept="application/json" hidden @change="importSnapshot" />
      </div>
    </section>

    <section class="boards">
      <div v-for="(s, si) in stacks" :key="si" class="board panel">
        <h2>{{ s.name }}</h2>
        <StackEditor
          :entries="s.entries"
          :fonts="manifest"
          :statuses="statuses"
          :weight="weight"
          @move="(i, d) => move(si, i, d)"
          @toggle="(i) => toggle(si, i)"
        />
        <PreviewPane
          :clusters="analyses[si].clusters"
          :font-by-id="fontById"
          :css-font-family="cssFamily(s)"
          :weight="weight"
          :selected="selected?.stack === si ? selected.ci : null"
          :changed-clusters="changedClusters[si]"
          :changed-lines="changedLines[si]"
          @select="(ci) => (selected = { stack: si, ci })"
          @lines="(ls) => onLines(si, ls)"
        />
        <p v-if="analyses[si].systemCount > 0" class="warn">
          ⚠ {{ analyses[si].systemCount }} 个字符不在任何示例字体内，实际渲染依赖系统字体，换行与字形因设备而异。
        </p>
      </div>
    </section>

    <section class="panel" v-if="selectedCluster">
      <h2>
        选中：<span class="big-char">{{ selectedCluster.text }}</span>
        <small>（{{ selectedCluster.codepoints.length }} 个码点，整体为一个字素簇）</small>
      </h2>
      <table class="grid">
        <thead>
          <tr>
            <th>码点</th>
            <th v-for="f in manifest" :key="f.id">
              <span class="dot" :style="{ background: f.color }"></span>{{ f.family }}
            </th>
            <th v-for="(s, i) in stacks" :key="i">{{ s.name }}实际使用</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="cp in selectedCluster.codepoints" :key="cp">
            <td>{{ cpLabel(cp) }}</td>
            <td v-for="f in manifest" :key="f.id" :class="covers(f, cp) ? 'yes' : 'no'">
              {{ covers(f, cp) ? '✓ 可绘制' : '✗ 无字形' }}
            </td>
            <td v-for="(a, i) in analyses" :key="i">
              {{ fontName(a.clusters[selected!.ci]?.cps.find((c) => c.cp === cp)?.fontId ?? 'system') }}
            </td>
          </tr>
        </tbody>
      </table>
    </section>

    <section class="panel">
      <h2>示例字体与覆盖范围</h2>
      <div v-for="f in manifest" :key="f.id" class="font-card">
        <span class="dot" :style="{ background: f.color }"></span>
        <div>
          <strong>{{ f.family }}</strong>
          <p>{{ f.blurb }}</p>
          <details>
            <summary>码点范围（{{ f.coverage.length }} 段）</summary>
            <code>{{ formatRanges(f.coverage) }}</code>
          </details>
        </div>
      </div>
      <p class="hint">三套字体均为程序生成的合成字形（方框斜杠 / 圆环 / 方框叉），可自由分发；字形的几何风格不同，便于肉眼区分当前生效的是哪一套。</p>
    </section>

    <section class="panel" v-if="comparison">
      <h2>与导入快照的对照</h2>
      <p v-if="comparison.stale" class="warn">例文已被修改，无法与快照逐字对照；把例文改回快照内容后可继续对照。</p>
      <template v-else>
        <div v-for="(st, i) in comparison.stacks" :key="i">
          <h3>{{ st.name }}</h3>
          <p v-if="st.diffs.length === 0" class="ok">✓ 与快照完全一致</p>
          <ul v-else>
            <li v-for="d in st.diffs.slice(0, 20)" :key="d.ci">
              第 {{ d.ci + 1 }} 簇「{{ d.ch }}」：{{ fontName(d.was) }} → {{ fontName(d.now) }}
            </li>
            <li v-if="st.diffs.length > 20">…共 {{ st.diffs.length }} 处差异</li>
          </ul>
        </div>
      </template>
    </section>

    <section class="panel">
      <h2>变化日志</h2>
      <ul class="log">
        <li v-for="(l, i) in logs" :key="i"><time>{{ l.time }}</time> {{ l.text }}</li>
      </ul>
    </section>
  </div>
</template>

<style>
body {
  margin: 0;
  background: #f1f5f9;
  color: #0f172a;
  font-family: -apple-system, 'PingFang SC', 'Microsoft YaHei', sans-serif;
}
</style>

<style scoped>
.page {
  max-width: 1180px;
  margin: 0 auto;
  padding: 24px 16px 64px;
  display: flex;
  flex-direction: column;
  gap: 16px;
}
h1 { font-size: 22px; margin: 0 0 8px; }
h2 { font-size: 15px; margin: 0 0 10px; }
h3 { font-size: 13px; margin: 8px 0 4px; }
header p { color: #475569; font-size: 13px; line-height: 1.7; margin: 0; }
.panel {
  background: #f8fafc;
  border: 1px solid #e2e8f0;
  border-radius: 12px;
  padding: 14px 16px;
}
.row { display: flex; gap: 16px; align-items: center; margin-bottom: 8px; flex-wrap: wrap; }
.wrap { row-gap: 8px; }
.inline { display: inline-flex; align-items: center; gap: 4px; font-weight: normal; }
label { font-size: 13px; font-weight: 600; display: flex; gap: 8px; align-items: center; }
textarea {
  width: 100%;
  box-sizing: border-box;
  font-size: 15px;
  padding: 8px 10px;
  border: 1px solid #cbd5e1;
  border-radius: 8px;
  font-family: inherit;
}
select { font-size: 13px; }
button {
  border: 1px solid #cbd5e1;
  background: #fff;
  border-radius: 8px;
  padding: 6px 12px;
  font-size: 13px;
  cursor: pointer;
}
button.primary { background: #0f172a; color: #fff; border-color: #0f172a; }
.boards { display: grid; grid-template-columns: 1fr 1fr; gap: 16px; }
@media (max-width: 900px) { .boards { grid-template-columns: 1fr; } }
.board { display: flex; flex-direction: column; gap: 10px; }
.dot { display: inline-block; width: 10px; height: 10px; border-radius: 50%; margin-right: 4px; }
.sim-item { display: flex; align-items: center; gap: 6px; font-size: 13px; }
.hint { font-size: 12px; color: #64748b; margin: 4px 0; }
.warn { color: #b45309; font-size: 13px; margin: 0; }
.ok { color: #059669; font-size: 13px; }
.big-char { font-size: 28px; background: #e2e8f0; border-radius: 6px; padding: 0 8px; }
table.grid { border-collapse: collapse; font-size: 13px; width: 100%; }
table.grid th, table.grid td { border: 1px solid #e2e8f0; padding: 6px 8px; text-align: left; background: #fff; }
td.yes { color: #059669; }
td.no { color: #cbd5e1; }
.font-card { display: flex; gap: 10px; padding: 8px 0; border-top: 1px solid #e2e8f0; font-size: 13px; }
.font-card p { margin: 2px 0; color: #475569; }
.font-card code { font-size: 11px; word-break: break-all; }
.log { list-style: none; margin: 0; padding: 0; max-height: 220px; overflow: auto; font-size: 12.5px; }
.log li { padding: 4px 0; border-top: 1px solid #e2e8f0; }
.log time { color: #94a3b8; margin-right: 8px; }
</style>
