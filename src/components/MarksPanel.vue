<script setup lang="ts">
import { computed } from 'vue'
import {
  beginPicker,
  deleteMark,
  renameMark,
  selectMark,
  state,
  updateMark,
} from '../core/store'
import { markColor } from '../core/validation'
import type { Mark } from '../core/types'

interface FieldDef {
  key: string
  label: string
}

const REPEAT_FIELDS: FieldDef[] = [
  { key: 'startId', label: '反复起点' },
  { key: 'endId', label: '反复终点' },
]

const VOLTA_FIELDS: FieldDef[] = [
  { key: 'startId', label: '反复起点' },
  { key: 'firstStartId', label: '第一房起' },
  { key: 'firstEndId', label: '第一房止' },
  { key: 'secondStartId', label: '第二房起' },
  { key: 'secondEndId', label: '第二房止' },
]

const errorCountByMark = computed<Record<string, number>>(() => {
  const map: Record<string, number> = {}
  for (const issue of state.issues) {
    if (issue.markId && issue.severity === 'error') {
      map[issue.markId] = (map[issue.markId] ?? 0) + 1
    }
  }
  return map
})

function issuesOf(markId: string) {
  return state.issues.filter((i) => i.markId === markId)
}

function labelOf(id: string): string {
  return state.measures.find((m) => m.id === id)?.label ?? '—'
}

function fieldValue(mark: Mark, key: string): string {
  return (mark as unknown as Record<string, string>)[key] ?? ''
}

function onRoleChange(mark: Mark, key: string, event: Event): void {
  const value = (event.target as HTMLSelectElement).value
  updateMark(mark.id, { [key]: value } as Partial<Mark>)
}

function onNameInput(mark: Mark, event: Event): void {
  renameMark(mark.id, (event.target as HTMLInputElement).value)
}

function summary(mark: Mark): string {
  if (mark.kind === 'repeat') {
    return `管第 ${labelOf(mark.startId)}–${labelOf(mark.endId)} 小节；到 ${labelOf(mark.endId)} 跳回 ${labelOf(mark.startId)}，整段两遍`
  }
  return (
    `起点 ${labelOf(mark.startId)}；第一房 ${labelOf(mark.firstStartId)}–${labelOf(mark.firstEndId)}（第一遍）；` +
    `第二房 ${labelOf(mark.secondStartId)}–${labelOf(mark.secondEndId)}（第二遍）`
  )
}
</script>

<template>
  <section class="panel marks-panel" aria-labelledby="marks-title">
    <header class="panel-head">
      <div>
        <h2 id="marks-title"><span class="section-no">4</span>反复记号编辑</h2>
        <p class="panel-hint">
          先选记号类型，再按页面上方向导在谱面上点小节；也可以直接用下拉框改端点。
          记号用颜色与谱面括号一一对应，点记号行可在上方高亮它管的段落。
        </p>
      </div>
      <div class="add-mark-buttons">
        <button
          type="button"
          class="btn btn-outline"
          :class="{ 'btn-active': state.picker?.mode === 'repeat' }"
          @click="beginPicker('repeat')"
        >
          ↻ 挑简单反复（无换结尾）
        </button>
        <button
          type="button"
          class="btn btn-primary"
          :class="{ 'btn-active': state.picker?.mode === 'volta' }"
          @click="beginPicker('volta')"
        >
          ①② 挑两遍换结尾
        </button>
      </div>
    </header>

    <details class="rule-help">
      <summary>课上只讲反复记号？这里是两种记号的走法</summary>
      <div class="rule-grid">
        <div class="rule-card rule-repeat">
          <h3>简单反复（一段，不换房）</h3>
          <p>
            在一排小节上指定<strong>起点</strong>和<strong>终点</strong>。顺读到终点末尾的反复点，
            跳回起点，把这一段<strong>再走一遍</strong>，然后继续往后。
            它可以完整地放在另一个换结尾记号的共同段里，形成内层反复（练习二）。
          </p>
        </div>
        <div class="rule-card rule-volta">
          <h3>两遍换结尾（第一房 / 第二房）</h3>
          <p>
            指定反复起点，以及<strong>第一房</strong>的起止、<strong>第二房</strong>的起止。
            第一遍走共同段和第一房，在第一房末尾跳回起点；第二遍重走共同段后
            <strong>跳过第一房</strong>，直接进第二房，再继续。两个房在小节顺序里要紧邻。
          </p>
        </div>
      </div>
    </details>

    <div v-if="state.marks.length === 0" class="marks-empty">
      还没有记号。点上面的「挑两遍换结尾」或「挑简单反复」，然后按向导在编号卡片上点选；
      也可以先载入顶部的两个内置练习看效果。
    </div>

    <div class="mark-list">
      <article
        v-for="mark in state.marks"
        :id="`mark-row-${mark.id}`"
        :key="mark.id"
        class="mark-row"
        :class="{
          'is-selected': state.selectedMarkId === mark.id,
          'has-error': (errorCountByMark[mark.id] ?? 0) > 0,
        }"
        :style="{ '--mark-color': markColor(state.marks, mark.id) }"
        @click="selectMark(mark.id)"
      >
        <span class="mark-stripe"></span>
        <div class="mark-body">
          <div class="mark-head">
            <span class="mark-type-badge" :class="mark.kind">
              {{ mark.kind === 'repeat' ? '↻ 简单反复' : '①② 两遍换结尾' }}
            </span>
            <input
              class="mark-name-input"
              :value="mark.name"
              maxlength="20"
              aria-label="记号名称"
              @click.stop
              @input="onNameInput(mark, $event)"
            />
            <span v-if="errorCountByMark[mark.id]" class="mark-error-count">
              {{ errorCountByMark[mark.id] }} 个问题
            </span>
            <button
              type="button"
              class="btn-delete"
              title="删除这个记号"
              @click.stop="deleteMark(mark.id)"
            >
              删除记号
            </button>
          </div>

          <div class="role-grid" @click.stop>
            <label v-for="f in mark.kind === 'repeat' ? REPEAT_FIELDS : VOLTA_FIELDS" :key="f.key" class="role-field">
              <span>{{ f.label }}</span>
              <select
                :value="fieldValue(mark, f.key)"
                :aria-label="`${mark.name} ${f.label}`"
                @change="onRoleChange(mark, f.key, $event)"
              >
                <option value="" disabled>选择小节…</option>
                <option v-for="m in state.measures" :key="m.id" :value="m.id">
                  第 {{ m.label }} 小节
                </option>
              </select>
            </label>
          </div>

          <p class="mark-summary">{{ summary(mark) }}</p>

          <ul v-if="issuesOf(mark.id).length" class="mark-issues">
            <li v-for="issue in issuesOf(mark.id)" :key="issue.key">{{ issue.message }}</li>
          </ul>
        </div>
      </article>
    </div>
  </section>
</template>

<style scoped>
.marks-panel {
  padding: 18px 20px 20px;
}
.panel-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
  margin-bottom: 14px;
  flex-wrap: wrap;
}
.panel-head h2 {
  display: flex;
  align-items: center;
  gap: 10px;
  font-size: 18px;
  margin: 0 0 4px;
}
.section-no {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  border-radius: 50%;
  background: var(--accent);
  color: #fff8f0;
  font-size: 14px;
  font-weight: 800;
}
.panel-hint {
  margin: 0;
  font-size: 12.5px;
  line-height: 1.6;
  color: var(--muted);
  max-width: 680px;
}
.add-mark-buttons {
  display: flex;
  gap: 10px;
  flex-wrap: wrap;
}
.btn-active {
  outline: 3px solid rgba(180, 69, 47, 0.25);
}

.rule-help {
  margin: 4px 0 16px;
  border: 1px solid #e4d9c0;
  border-radius: 12px;
  background: #faf6ec;
  padding: 10px 14px;
}
.rule-help summary {
  cursor: pointer;
  font-size: 13px;
  font-weight: 700;
  color: #6f6249;
}
.rule-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(280px, 1fr));
  gap: 12px;
  margin-top: 12px;
}
.rule-card {
  border-radius: 10px;
  padding: 12px 14px;
  border: 1px solid #e4d9c0;
  background: #fffdf8;
}
.rule-card h3 {
  margin: 0 0 6px;
  font-size: 14px;
}
.rule-repeat h3 { color: #0f766e; }
.rule-volta h3 { color: #1d4ed8; }
.rule-card p {
  margin: 0;
  font-size: 12.5px;
  line-height: 1.7;
  color: var(--ink-soft);
}

.marks-empty {
  border: 1.5px dashed #d3c5a6;
  border-radius: 14px;
  padding: 26px 20px;
  text-align: center;
  color: var(--muted);
  font-size: 13.5px;
  line-height: 1.7;
  background: #faf6ec;
}

.mark-list {
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.mark-row {
  position: relative;
  display: flex;
  border: 1.5px solid #e2d7bf;
  border-radius: 14px;
  background: #fffdf8;
  overflow: hidden;
  cursor: pointer;
  transition: border-color 0.15s ease, box-shadow 0.15s ease;
}
.mark-row:hover {
  border-color: #c9b48f;
}
.mark-row.is-selected {
  border-color: var(--mark-color);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--mark-color) 16%, transparent);
}
.mark-row.has-error {
  border-color: #e08a6b;
  background: #fffaf6;
}
.mark-stripe {
  flex: none;
  width: 6px;
  background: var(--mark-color);
}
.mark-body {
  flex: 1;
  min-width: 0;
  padding: 12px 16px 14px;
}
.mark-head {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  margin-bottom: 10px;
}
.mark-type-badge {
  font-size: 12px;
  font-weight: 800;
  border-radius: 999px;
  padding: 3px 11px;
  border: 1px solid;
  white-space: nowrap;
}
.mark-type-badge.repeat {
  color: #0f766e;
  background: #e6f4f2;
  border-color: #9fd4cd;
}
.mark-type-badge.volta {
  color: #1d4ed8;
  background: #eaf0fe;
  border-color: #b9ccf7;
}
.mark-name-input {
  flex: 1;
  min-width: 140px;
  max-width: 260px;
  border: 1px solid transparent;
  border-radius: 8px;
  background: transparent;
  font-size: 15px;
  font-weight: 800;
  color: var(--ink);
  padding: 4px 8px;
  font-family: inherit;
}
.mark-name-input:hover {
  border-color: #e2d7bf;
  background: #fff;
}
.mark-name-input:focus {
  outline: none;
  border-color: var(--mark-color);
  background: #fff;
}
.mark-error-count {
  font-size: 11.5px;
  font-weight: 800;
  color: #9a3412;
  background: #ffedd5;
  border: 1px solid #fdba74;
  border-radius: 999px;
  padding: 2px 9px;
}
.btn-delete {
  margin-left: auto;
  border: 1px solid #e3c9bd;
  background: #fff;
  color: #a35a44;
  border-radius: 8px;
  padding: 5px 12px;
  font-size: 12.5px;
  font-weight: 700;
  cursor: pointer;
}
.btn-delete:hover {
  background: #b4452f;
  border-color: #b4452f;
  color: #fff;
}

.role-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
  gap: 8px 10px;
}
.role-field {
  display: flex;
  flex-direction: column;
  gap: 3px;
  font-size: 11.5px;
  font-weight: 700;
  color: #6f6249;
}
.role-field select {
  appearance: none;
  width: 100%;
  border: 1.5px solid #d8c9a8;
  border-radius: 9px;
  background:
    linear-gradient(45deg, transparent 50%, #8a8175 50%) calc(100% - 14px) 55% / 6px 6px no-repeat,
    linear-gradient(135deg, #8a8175 50%, transparent 50%) calc(100% - 9px) 55% / 6px 6px no-repeat,
    #fffdf8;
  padding: 7px 26px 7px 10px;
  font-size: 13px;
  font-weight: 600;
  color: var(--ink);
  font-family: inherit;
  cursor: pointer;
}
.role-field select:focus {
  outline: none;
  border-color: var(--mark-color);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--mark-color) 15%, transparent);
}
.mark-summary {
  margin: 10px 0 0;
  font-size: 12.5px;
  line-height: 1.6;
  color: var(--muted);
}
.mark-issues {
  margin: 8px 0 0;
  padding-left: 18px;
  color: #9a3412;
  font-size: 12.5px;
  line-height: 1.6;
}
.mark-issues li {
  margin: 2px 0;
}
</style>
