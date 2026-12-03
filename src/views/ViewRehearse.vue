<script setup lang="ts">
import { computed, ref } from 'vue'
import { board } from '../state/board'
import type { Phase } from '../engine/types'
import { exportDocToText } from '../engine/exporter'

const editingSeg = ref<string | null>(null)
const editingPhase = ref<Phase>('post')
const expanded = ref<Record<string, boolean>>({})
const exportText = ref('')
const copied = ref(false)

const segRows = computed(() =>
  board.show.segments.map((seg, i) => {
    const within = board.planOf(
      board.transitions.find((t) => t.fromSeg === i && t.toSeg === i)!,
    )
    const incoming =
      i === 0
        ? null
        : board.planOf(board.transitions.find((t) => t.toSeg === i && t.kind === 'between')!)
    return { seg, i, within, incoming }
  }),
)

const confirmState = computed(() => board.confirmations.value)

function confirmOf(segId: string) {
  return confirmState.value.find((c) => c.segId === segId)
}

const totalActions = computed(() =>
  segRows.value.reduce((sum, r) => sum + (r.within?.actions ?? 0), 0),
)

const infeasible = computed(() => segRows.value.filter((r) => !r.within.feasible))

function toggleExpand(key: string): void {
  expanded.value[key] = !expanded.value[key]
}

function startEdit(segId: string, phase: Phase): void {
  editingSeg.value = segId
  editingPhase.value = phase
}

const rejectMsg = ref('')
let rejectTimer: ReturnType<typeof setTimeout> | undefined

function applyEdit(itemId: string): void {
  if (!editingSeg.value) return
  const ok = board.toggleDraftItem(editingSeg.value, editingPhase.value, itemId)
  if (!ok) {
    rejectMsg.value = `「${board.findItem(board.show, itemId)?.name ?? itemId}」会和已有的一件占同一位置，已拦下`
    if (rejectTimer) clearTimeout(rejectTimer)
    rejectTimer = setTimeout(() => (rejectMsg.value = ''), 2600)
  }
}

const editItems = computed(() => {
  if (!editingSeg.value) return []
  const list = board.state.drafts[editingSeg.value]?.[editingPhase.value] ?? []
  return board.show.wardrobe.map((it) => ({ ...it, on: list.includes(it.id) }))
})

const report = computed(() => board.state.report)

function reportLabel(key: string): string {
  const t = board.transitions.find((x) => x.key === key)
  return t?.label ?? key
}

function doExport(): void {
  exportText.value = exportDocToText(board.buildExport())
  copied.value = false
}

async function copyExport(): Promise<void> {
  try {
    await navigator.clipboard.writeText(exportText.value)
    copied.value = true
    setTimeout(() => (copied.value = false), 1800)
  } catch {
    copied.value = false
  }
}

function downloadExport(): void {
  const doc = board.buildExport()
  const blob = new Blob([JSON.stringify(doc, null, 2)], { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = 'costume-quickchange.json'
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
</script>

<template>
  <div class="rehearsewrap">
    <section class="card">
      <div class="card__head">
        <div>
          <span class="eyebrow">连排</span>
          <h3 class="card__title">三段连续练习</h3>
          <p class="card__sub">改某一处后，只有受影响的换装会重算；已人工确认的段如果被改动波及，会标记为过期。</p>
        </div>
        <div class="rehearse__summary">
          <span class="chip chip--teal">{{ totalActions }} 个动作</span>
          <span v-if="infeasible.length" class="chip chip--danger">
            {{ infeasible.length }} 段不可行
          </span>
          <button class="btn btn--small" type="button" @click="board.refreshPlans(true)">全部重算</button>
        </div>
      </div>
      <div class="card__body">
        <ol class="rehearselist">
          <li v-for="row in segRows" :key="row.seg.id" class="rehearseitem">
            <div class="rehearseitem__head">
              <div class="rehearseitem__title">
                <span class="rehearseitem__idx">{{ row.i + 1 }}</span>
                <div>
                  <h4>{{ row.seg.title }}</h4>
                  <p class="muted">{{ row.seg.brief }}</p>
                </div>
              </div>
              <div class="rehearseitem__chips">
                <span
                  class="chip"
                  :class="confirmOf(row.seg.id)?.status === 'ok' ? 'chip--teal' : confirmOf(row.seg.id)?.status === 'stale' ? 'chip--danger' : 'chip--muted'"
                >
                  {{
                    confirmOf(row.seg.id)?.status === 'ok'
                      ? '已人工确认'
                      : confirmOf(row.seg.id)?.status === 'stale'
                        ? '确认已过期'
                        : '未确认'
                  }}
                </span>
                <span class="chip" :class="row.within.feasible ? 'chip--muted' : 'chip--danger'">
                  {{ row.within.actions }} 步{{ row.within.feasible ? '' : ' · 无解' }}
                </span>
              </div>
            </div>

            <div class="rehearseitem__body">
              <div class="rehearseitem__flows">
                <button type="button" class="flowbtn" @click="toggleExpand(`${row.seg.id}:within`)">
                  <span class="eyebrow">段内</span>
                  <span>{{ row.within.sequence.length }} 个动作 · 共 {{ row.within.actions }} 步</span>
                  <span class="flowbtn__caret">{{ expanded[`${row.seg.id}:within`] ? '▾' : '▸' }}</span>
                </button>
                <button
                  v-if="row.incoming"
                  type="button"
                  class="flowbtn"
                  @click="toggleExpand(`${row.seg.id}:incoming`)"
                >
                  <span class="eyebrow">衔接上段</span>
                  <span>{{ row.incoming.actions }} 步{{ row.incoming.feasible ? '' : ' · 无解' }}</span>
                  <span class="flowbtn__caret">{{ expanded[`${row.seg.id}:incoming`] ? '▾' : '▸' }}</span>
                </button>
                <div class="rehearseitem__actions">
                  <button class="linkbtn" type="button" @click="startEdit(row.seg.id, 'post')">改出场套</button>
                  <button class="linkbtn" type="button" @click="startEdit(row.seg.id, 'pre')">改入场套</button>
                  <button
                    v-if="confirmOf(row.seg.id)?.status !== 'none'"
                    class="linkbtn"
                    type="button"
                    @click="board.unconfirmSegment(row.seg.id)"
                  >撤销确认</button>
                  <button
                    v-else
                    class="linkbtn"
                    type="button"
                    @click="board.confirmSegment(row.seg.id)"
                  >确认本段</button>
                </div>
              </div>

              <div v-if="expanded[`${row.seg.id}:within`]" class="stepslist">
                <div
                  v-for="s in row.within.sequence"
                  :key="`${s.item.id}-${s.order}`"
                  class="stepslist__row"
                >{{ s.order }}. {{ s.action === 'add' ? '＋' : '－' }} {{ s.item.name }}
                  <span class="muted">{{ s.temp ? '（临时）' : '' }} {{ s.detail }}</span>
                </div>
                <div v-for="p in row.within.problems" :key="p.message" class="stepslist__problem">
                  {{ p.message }}
                </div>
              </div>

              <div v-if="row.incoming && expanded[`${row.seg.id}:incoming`]" class="stepslist">
                <div v-for="s in row.incoming.sequence" :key="`${s.item.id}-${s.order}`" class="stepslist__row">
                  {{ s.order }}. {{ s.action === 'add' ? '＋' : '－' }} {{ s.item.name }}
                  <span class="muted">{{ s.temp ? '（临时）' : '' }}</span>
                </div>
                <div v-for="p in row.incoming.problems" :key="p.message" class="stepslist__problem">
                  {{ p.message }}
                </div>
              </div>

              <div v-if="confirmOf(row.seg.id)?.status === 'stale'" class="stale">
                本段或相邻衔接的换装已变化，之前的确认不再适用，请重看后再确认。
              </div>
            </div>
          </li>
        </ol>

        <div v-if="editingSeg" class="editpanel">
          <div class="editpanel__head">
            <div>
              <span class="eyebrow">局部修改</span>
              <h4>{{ board.show.segments.find((s) => s.id === editingSeg)?.title }} · {{ editingPhase === 'pre' ? '入场套' : '出场套' }}</h4>
            </div>
            <button class="linkbtn" type="button" @click="editingSeg = null">关闭</button>
          </div>
          <div class="editpanel__chips">
            <button
              v-for="it in editItems"
              :key="it.id"
              type="button"
              class="editswatch"
              :class="{ 'editswatch--on': it.on }"
              @click="applyEdit(it.id)"
            >
              <span class="swatch" :style="{ background: it.color }" aria-hidden="true" />
              {{ it.name }}
            </button>
          </div>
          <p v-if="rejectMsg" class="rejectmsg">{{ rejectMsg }}</p>
          <p class="editpanel__hint muted">每次点选都会触发增量重算；只重新计算输入发生变化的换装。同位置的两件不能同时选。</p>
        </div>

        <div class="recalc">
          <div class="recalc__head">
            <span class="eyebrow">增量重算报告</span>
            <span class="chip chip--muted">{{ report.at ? new Date(report.at).toLocaleTimeString() : '尚未计算' }}</span>
          </div>
          <p v-if="report.edit" class="recalc__edit">最近修改：{{ report.edit }}</p>
          <div class="recalc__cols">
            <div>
              <p class="eyebrow">重算</p>
              <div class="recalc__chips">
                <span v-for="k in report.recomputed" :key="k" class="chip chip--accent">{{ reportLabel(k) }}</span>
                <span v-if="!report.recomputed.length" class="muted">无</span>
              </div>
            </div>
            <div>
              <p class="eyebrow">沿用缓存</p>
              <div class="recalc__chips">
                <span v-for="k in report.reused" :key="k" class="chip chip--teal">{{ reportLabel(k) }}</span>
                <span v-if="!report.reused.length" class="muted">无</span>
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>

    <section class="card">
      <div class="card__head">
        <div>
          <span class="eyebrow">导出</span>
          <h3 class="card__title">每段实际要准备的件</h3>
          <p class="card__sub">包含段内与段间动作、替用品结果、失效配件与未确认提醒。</p>
        </div>
        <div class="rehearse__summary">
          <button class="btn btn--small" type="button" @click="doExport">生成清单</button>
          <button class="btn btn--ghost btn--small" type="button" @click="downloadExport">下载 JSON</button>
        </div>
      </div>
      <div class="card__body">
        <div v-if="!exportText" class="muted export__hint">点「生成清单」查看准备单文本。</div>
        <template v-else>
          <div class="export__tools">
            <button class="btn btn--ghost btn--small" type="button" @click="copyExport">
              {{ copied ? '已复制' : '复制文本' }}
            </button>
          </div>
          <pre class="export__pre">{{ exportText }}</pre>
        </template>
      </div>
    </section>
  </div>
</template>

<style scoped>
.rehearsewrap {
  display: flex;
  flex-direction: column;
  gap: 18px;
}

.rehearse__summary {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.rehearselist {
  display: flex;
  flex-direction: column;
  gap: 10px;
  counter-reset: rehearse;
}

.rehearseitem {
  border: 1px solid var(--line-soft);
  border-radius: 11px;
  background: var(--card);
  overflow: hidden;
}

.rehearseitem__head {
  display: flex;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 14px;
  background: var(--paper);
  border-bottom: 1px dashed var(--line-soft);
  flex-wrap: wrap;
}

.rehearseitem__title {
  display: flex;
  gap: 10px;
  align-items: flex-start;
}

.rehearseitem__title h4 {
  font-size: 14px;
}

.rehearseitem__title p {
  font-size: 11.5px;
  line-height: 1.6;
  margin-top: 3px;
  max-width: 560px;
}

.rehearseitem__idx {
  width: 20px;
  height: 20px;
  border-radius: 50%;
  background: var(--ink);
  color: var(--paper);
  display: grid;
  place-items: center;
  font-size: 11px;
  flex: none;
}

.rehearseitem__chips {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
  align-items: center;
}

.rehearseitem__body {
  padding: 11px 14px 13px;
  display: flex;
  flex-direction: column;
  gap: 9px;
}

.rehearseitem__flows {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.flowbtn {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  border: 1px solid var(--line-soft);
  background: var(--paper);
  border-radius: 7px;
  padding: 5px 9px;
  font-size: 11.5px;
  color: var(--ink-soft);
}

.flowbtn:hover {
  border-color: var(--ink-soft);
}

.flowbtn__caret {
  color: var(--ink-faint);
}

.rehearseitem__actions {
  display: flex;
  gap: 10px;
  flex-wrap: wrap;
  margin-left: auto;
}

.stepslist {
  border-left: 2px solid var(--line);
  padding-left: 11px;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.stepslist__row {
  font-size: 12px;
  color: var(--ink-soft);
  line-height: 1.6;
}

.stepslist__problem {
  font-size: 11.5px;
  color: var(--danger);
  line-height: 1.6;
}

.stale {
  font-size: 11.5px;
  color: var(--danger);
  background: #f7e3df;
  border: 1px dashed #d8b2ac;
  border-radius: 7px;
  padding: 7px 9px;
  line-height: 1.65;
}

.editpanel {
  margin-top: 14px;
  border: 1px solid var(--line);
  border-radius: 10px;
  padding: 11px 13px;
  background: var(--paper);
}

.editpanel__head {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  gap: 10px;
  margin-bottom: 8px;
}

.editpanel__head h4 {
  font-size: 13px;
  margin-top: 3px;
}

.editpanel__chips {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
  max-height: 190px;
  overflow-y: auto;
}

.editswatch {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  border: 1px solid var(--line-soft);
  border-radius: 6px;
  background: var(--card);
  padding: 3px 7px;
  font-size: 11.5px;
  color: var(--ink-faint);
}

.editswatch--on {
  border-color: var(--ink-soft);
  color: var(--ink);
}

.rejectmsg {
  font-size: 11.5px;
  color: var(--danger);
  background: #f7e3df;
  border: 1px dashed #d8b2ac;
  border-radius: 7px;
  padding: 6px 9px;
  margin-top: 9px;
}

.editpanel__hint {
  font-size: 11px;
  margin-top: 9px;
}

.recalc {
  margin-top: 14px;
  border-top: 1px dashed var(--line-soft);
  padding-top: 11px;
}

.recalc__head {
  display: flex;
  justify-content: space-between;
  align-items: center;
}

.recalc__edit {
  font-size: 11.5px;
  color: var(--ink-soft);
  margin: 6px 0;
}

.recalc__cols {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 14px;
  margin-top: 6px;
}

.recalc__chips {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
  margin-top: 5px;
}

.export__hint {
  font-size: 12.5px;
}

.export__tools {
  display: flex;
  justify-content: flex-end;
  margin-bottom: 8px;
}

.export__pre {
  margin: 0;
  font-family: "SF Mono", "Menlo", monospace;
  font-size: 11.5px;
  line-height: 1.7;
  background: #fbf8f1;
  border: 1px solid var(--line-soft);
  border-radius: 9px;
  padding: 13px 15px;
  white-space: pre-wrap;
  color: var(--ink-soft);
  max-height: 460px;
  overflow: auto;
}

@media (max-width: 720px) {
  .recalc__cols {
    grid-template-columns: 1fr;
  }
}
</style>
