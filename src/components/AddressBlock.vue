<script setup lang="ts">
import { computed, reactive, ref } from 'vue'
import { FORMATS, SHARED_KEYS, formatById } from '../address/formats'
import { parsePasted, type ParsedLine } from '../address/parse'
import type { ConfirmedAddress } from '../address/types'

const props = defineProps<{ title: string }>()
const emit = defineEmits<{ (e: 'print', payload: ConfirmedAddress): void }>()

// 每个实例一个前缀，保证同页两个表单的输入框 id 不冲突
let seq = 0
const uid = `ab-${++seq}`

/* ---------- 地区格式与值存储 ---------- */

const formatId = ref(FORMATS[0].id)
const format = computed(() => formatById(formatId.value))

/** 共用字段（收件人/街道/门牌）：切换格式时直接带过去 */
const shared = reactive<Record<string, string>>({ recipient: '', street: '', house: '' })
/** 各格式私有字段的暂存：按格式分开存，切回来还在；同名不同义的字段互不覆盖 */
const drafts = reactive<Record<string, Record<string, string>>>(
  Object.fromEntries(FORMATS.map((f) => [f.id, {}])),
)

const isShared = (key: string) => (SHARED_KEYS as readonly string[]).includes(key)

function valueOf(key: string): string {
  return isShared(key) ? (shared[key] ?? '') : (drafts[formatId.value]?.[key] ?? '')
}
function setValue(key: string, v: string) {
  if (isShared(key)) shared[key] = v
  else drafts[formatId.value][key] = v
}

const currentValues = computed<Record<string, string>>(() =>
  Object.fromEntries(format.value.fields.map((f) => [f.key, valueOf(f.key)])),
)

/** 只在别的格式里出现的非空值：提示收在哪里；同名不同义的也提示未合并 */
const stashedHints = computed<string[]>(() => {
  const hints: string[] = []
  for (const f of FORMATS) {
    if (f.id === formatId.value) continue
    for (const field of f.fields) {
      if (isShared(field.key)) continue
      const v = drafts[f.id]?.[field.key]?.trim()
      if (!v) continue
      const here = format.value.fields.find((x) => x.key === field.key)
      if (!here) {
        hints.push(
          `「${field.label}：${v}」在${format.value.name}没有对应栏位，已收在「${f.name}」的暂存里，切回去还能继续用。`,
        )
      } else if (here.meaning !== field.meaning) {
        hints.push(
          `「${f.name}」的${field.label}（${field.meaning}）和这里的${here.label}（${here.meaning}）同名不同义，没有自动合并；原值「${v}」仍留在「${f.name}」暂存中。`,
        )
      }
    }
  }
  return hints
})

/* ---------- 撤销（采用/撤销同时作用于表单与预览） ---------- */

interface Snapshot {
  shared: Record<string, string>
  drafts: Record<string, Record<string, string>>
}
const undoStack = ref<Snapshot[]>([])
const takeSnapshot = (): Snapshot => JSON.parse(JSON.stringify({ shared, drafts }))
function pushUndo() {
  undoStack.value.push(takeSnapshot())
}
function undo() {
  const s = undoStack.value.pop()
  if (!s) return
  Object.assign(shared, s.shared)
  for (const f of FORMATS) drafts[f.id] = { ...(s.drafts[f.id] ?? {}) }
}

/* ---------- 粘贴逐行分配 ---------- */

const pasteText = ref('')
const parsed = ref<ParsedLine[] | null>(null)
/** 行号 -> 目标字段键（'' 表示暂不分配，留待判断） */
const assignments = reactive<Record<number, string>>({})

function runParse() {
  if (!pasteText.value.trim()) return
  const lines = parsePasted(pasteText.value, format.value)
  parsed.value = lines
  Object.keys(assignments).forEach((k) => delete assignments[+k])
  lines.forEach((l, i) => {
    assignments[i] = l.fieldKey ?? ''
  })
}
function loadSample() {
  pasteText.value = format.value.sample
  runParse()
}
function applyPaste() {
  if (!parsed.value) return
  pushUndo()
  parsed.value.forEach((line, i) => {
    const key = assignments[i]
    if (key) setValue(key, line.raw)
  })
  parsed.value = null
  pasteText.value = ''
}
function cancelPaste() {
  parsed.value = null
}

/* ---------- 邮签 ---------- */

function labelRows(fmtId: string, values: Record<string, string>) {
  const fmt = formatById(fmtId)
  return fmt.labelLines.map((keys) =>
    keys
      .map((k) => {
        const v = (values[k] ?? '').trim()
        if (!v) return null
        const def = fmt.fields.find((f) => f.key === k)
        return (def?.labelPrefix ?? '') + v
      })
      .filter(Boolean)
      .join('，'),
  )
}
const previewRows = computed(() => labelRows(formatId.value, currentValues.value))

/* ---------- 校验与提交 ---------- */

const errors = ref<Record<string, string>>({})
const confirmed = ref<ConfirmedAddress | null>(null)

function submit() {
  const errs: Record<string, string> = {}
  for (const f of format.value.fields) {
    const v = valueOf(f.key).trim()
    if (f.required && !v) errs[f.key] = `${f.label}为必填项`
    else if (v && f.pattern && !f.pattern.test(v)) errs[f.key] = f.patternHint ?? `${f.label}格式不正确`
  }
  errors.value = errs
  const firstKey = Object.keys(errs)[0]
  if (firstKey) {
    // 把错误指回实际可编辑的输入框
    document.getElementById(`${uid}-${firstKey}`)?.focus()
    confirmed.value = null
    return
  }
  confirmed.value = {
    formatId: formatId.value,
    formatName: format.value.name,
    values: { ...currentValues.value },
  }
}

const confirmedRows = computed(() =>
  confirmed.value ? labelRows(confirmed.value.formatId, confirmed.value.values) : [],
)
/** 确认之后又改过：提示打印用的仍是上次确认的值 */
const dirtySinceConfirm = computed(
  () => confirmed.value !== null && JSON.stringify(confirmed.value.values) !== JSON.stringify(currentValues.value),
)

function printLabel() {
  if (confirmed.value) emit('print', confirmed.value)
}

/* ---------- 对外：复制地址 / 重置 ---------- */

function currentPayload(): ConfirmedAddress {
  return { formatId: formatId.value, formatName: format.value.name, values: { ...currentValues.value } }
}
function importAddress(p: ConfirmedAddress) {
  pushUndo()
  formatId.value = p.formatId
  for (const [k, v] of Object.entries(p.values)) setValue(k, v)
  errors.value = {}
  confirmed.value = null
}
function reset() {
  Object.keys(shared).forEach((k) => (shared[k] = ''))
  drafts[formatId.value] = {}
  errors.value = {}
  confirmed.value = null
  parsed.value = null
  pasteText.value = ''
  undoStack.value = []
}

defineExpose({ currentPayload, importAddress, reset })
</script>

<template>
  <section class="address-block">
    <header class="ab-head">
      <h2>{{ props.title }}</h2>
      <label class="fmt-picker">
        地区格式
        <select v-model="formatId">
          <option v-for="f in FORMATS" :key="f.id" :value="f.id">{{ f.name }}</option>
        </select>
      </label>
    </header>
    <p class="fmt-desc">
      {{ format.description }}
      <span class="badge">{{ format.hasPostalCode ? '有邮码' : '无邮码' }}</span>
    </p>

    <div v-if="stashedHints.length" class="hints">
      <p v-for="(h, i) in stashedHints" :key="i">📦 {{ h }}</p>
    </div>

    <!-- 输入区 -->
    <div class="fields">
      <div v-for="f in format.fields" :key="f.key" class="field" :class="{ invalid: errors[f.key] }">
        <label :for="`${uid}-${f.key}`">
          {{ f.label }}
          <span v-if="f.required" class="req">*</span>
          <span v-if="f.shared" class="tag">共用</span>
        </label>
        <input
          :id="`${uid}-${f.key}`"
          :value="valueOf(f.key)"
          :placeholder="f.placeholder"
          @input="setValue(f.key, ($event.target as HTMLInputElement).value)"
        />
        <small class="meaning">{{ f.meaning }}</small>
        <small v-if="errors[f.key]" class="err">⚠ {{ errors[f.key] }}</small>
      </div>
    </div>

    <!-- 粘贴逐行分配 -->
    <details class="paste">
      <summary>粘贴一段按行抄来的地址</summary>
      <textarea v-model="pasteText" rows="5" placeholder="每行一段，贴入后点「逐行分配」"></textarea>
      <div class="paste-actions">
        <button type="button" @click="runParse">逐行分配</button>
        <button type="button" @click="loadSample">载入{{ format.name }}样例</button>
      </div>
      <ul v-if="parsed" class="parsed">
        <li v-for="(line, i) in parsed" :key="i" :class="line.status">
          <span class="raw">{{ line.raw }}</span>
          <select v-model="assignments[i]">
            <option value="">（暂不分配，留待判断）</option>
            <option v-for="f in format.fields" :key="f.key" :value="f.key">
              {{ f.label }}{{ line.candidates.includes(f.key) ? '（候选）' : '' }}
            </option>
          </select>
          <span class="st">{{ line.status === 'auto' ? '已分配' : line.status === 'ambiguous' ? '歧义' : '多余' }}</span>
        </li>
      </ul>
      <div v-if="parsed" class="paste-actions">
        <button type="button" class="primary" @click="applyPaste">采用（写入表单并更新预览）</button>
        <button type="button" @click="cancelPaste">放弃这次分配</button>
      </div>
    </details>
    <button type="button" class="undo" :disabled="!undoStack.length" @click="undo">
      撤销上一次采用/复制（{{ undoStack.length }}）
    </button>

    <!-- 邮签预览：每行一个编号，长门牌折行后仍能看出属于哪一行 -->
    <div class="label-preview">
      <h3>邮签预览（随输入实时更新）</h3>
      <div class="label">
        <div v-for="(row, i) in previewRows" :key="i" class="label-row">
          <span class="lineno">{{ i + 1 }}</span>
          <span class="linetext" :class="{ empty: !row }">{{ row || '（待填）' }}</span>
        </div>
      </div>
    </div>

    <!-- 校对清单 -->
    <table class="checklist">
      <thead>
        <tr><th>字段</th><th>含义</th><th>当前值</th><th>状态</th></tr>
      </thead>
      <tbody>
        <tr v-for="f in format.fields" :key="f.key" :class="{ invalid: errors[f.key] }">
          <td>{{ f.label }}{{ f.required ? ' *' : '' }}</td>
          <td>{{ f.meaning }}</td>
          <td>{{ valueOf(f.key) || '—' }}</td>
          <td>{{ errors[f.key] ? '✗ ' + errors[f.key] : valueOf(f.key) ? '✓' : f.required ? '待填' : '可空' }}</td>
        </tr>
      </tbody>
    </table>

    <div class="submit-row">
      <button type="button" class="primary" @click="submit">确认提交</button>
      <button type="button" :disabled="!confirmed" @click="printLabel">打印邮签（仅用确认值）</button>
      <span v-if="dirtySinceConfirm" class="warn">表单在确认后又有修改，打印仍使用上次确认的值</span>
    </div>

    <div v-if="confirmed" class="confirmed">
      <h3>已确认邮签（{{ confirmed.formatName }}，打印以此为准）</h3>
      <div class="label final">
        <div v-for="(row, i) in confirmedRows" :key="i" class="label-row">
          <span class="lineno">{{ i + 1 }}</span>
          <span class="linetext">{{ row }}</span>
        </div>
      </div>
    </div>
  </section>
</template>

<style scoped>
.address-block { border: 1px solid #d0d7de; border-radius: 8px; padding: 16px; background: #fff; }
.ab-head { display: flex; justify-content: space-between; align-items: center; gap: 12px; }
.ab-head h2 { margin: 0; font-size: 18px; }
.fmt-picker { font-size: 13px; color: #57606a; }
.fmt-picker select { margin-left: 6px; }
.fmt-desc { color: #57606a; font-size: 13px; margin: 8px 0; }
.badge { background: #ddf4e4; color: #1a7f37; border-radius: 10px; padding: 1px 8px; font-size: 12px; margin-left: 6px; }
.hints { background: #fff8c5; border: 1px solid #eac54f; border-radius: 6px; padding: 8px 12px; font-size: 13px; }
.hints p { margin: 4px 0; }
.fields { display: grid; grid-template-columns: 1fr 1fr; gap: 10px 16px; margin: 12px 0; }
.field { display: flex; flex-direction: column; gap: 2px; }
.field label { font-size: 13px; font-weight: 600; }
.req { color: #cf222e; }
.tag { background: #ddf4ff; color: #0969da; border-radius: 8px; padding: 0 6px; font-size: 11px; margin-left: 4px; }
.field input { padding: 6px 8px; border: 1px solid #d0d7de; border-radius: 6px; font-size: 14px; }
.field.invalid input { border-color: #cf222e; }
.meaning { color: #57606a; }
.err { color: #cf222e; }
.paste { margin: 8px 0; border: 1px dashed #d0d7de; border-radius: 6px; padding: 8px 12px; }
.paste textarea { width: 100%; margin-top: 8px; font-family: inherit; box-sizing: border-box; }
.paste-actions { display: flex; gap: 8px; margin: 8px 0; }
.parsed { list-style: none; padding: 0; margin: 8px 0; font-size: 13px; }
.parsed li { display: flex; align-items: center; gap: 8px; padding: 4px 0; border-bottom: 1px solid #eaeef2; }
.parsed .raw { flex: 1; font-family: ui-monospace, monospace; }
.parsed li.ambiguous .raw { color: #9a6700; }
.parsed li.extra .raw { color: #cf222e; text-decoration: line-through; }
.parsed .st { font-size: 12px; color: #57606a; width: 48px; text-align: right; }
.undo { margin: 4px 0 12px; }
.label-preview h3, .confirmed h3 { font-size: 14px; margin: 12px 0 6px; }
.label { border: 2px solid #24292f; border-radius: 4px; padding: 10px 12px; max-width: 340px; background: #fff; }
.label.final { border-style: double; border-width: 4px; }
.label-row { display: flex; gap: 8px; align-items: baseline; }
.lineno {
  flex: 0 0 18px; height: 18px; border-radius: 50%; background: #24292f; color: #fff;
  font-size: 11px; display: inline-flex; align-items: center; justify-content: center;
  position: relative; top: -1px;
}
.linetext { font-family: ui-monospace, monospace; font-size: 14px; word-break: break-all; }
.linetext.empty { color: #8c959f; }
.checklist { width: 100%; border-collapse: collapse; font-size: 13px; margin-top: 8px; }
.checklist th, .checklist td { border: 1px solid #d0d7de; padding: 4px 8px; text-align: left; }
.checklist tr.invalid td { background: #ffebe9; }
.submit-row { display: flex; align-items: center; gap: 10px; margin-top: 12px; }
.warn { color: #9a6700; font-size: 13px; }
button { padding: 5px 12px; border: 1px solid #d0d7de; border-radius: 6px; background: #f6f8fa; cursor: pointer; font-size: 13px; }
button.primary { background: #1f883d; border-color: #1f883d; color: #fff; }
button:disabled { opacity: 0.5; cursor: not-allowed; }
</style>
