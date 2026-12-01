<script setup lang="ts">
import type { EditorDraft, RecordKind } from '../types'
import { state, previewDiff, closeEditor, applyEditor } from '../store/workspace'
import { LINES, getLine } from '../data/lines'
import { money } from '../engine/time'

// 组件仅在 state.editor 非空时由父级 v-if 挂载，整个编辑周期内该草稿对象保持不变
const form = state.editor as EditorDraft

const titleMap: Record<EditorDraft['mode'], string> = {
  'create-alight': '补录漏掉的下车记录',
  'edit-record': '更正记录（时间 / 站点）',
  'create-record': '新增一条记录'
}

function setKind(k: RecordKind) {
  form.kind = k
  if (k === 'board') form.phase = 'in'
  if (k === 'alight') form.phase = 'out'
}
function onLineChange() {
  const line = getLine(form.lineId)
  form.stopId = line.stops[0].id
}

const kindOptions: { value: RecordKind; label: string }[] = [
  { value: 'board', label: '上车记录' },
  { value: 'alight', label: '下车记录' },
  { value: 'swipe', label: '刷卡记录' }
]

function diffToneClass(tone: string): string {
  return tone === 'up' ? 'tone-up' : tone === 'down' ? 'tone-down' : 'tone-info'
}
</script>

<template>
  <div class="modal-mask" @click.self="closeEditor()">
    <div class="modal" role="dialog" aria-modal="true">
      <div class="modal-head">
        <span style="font-size:20px">✏️</span>
        <h3>{{ titleMap[form.mode] }}</h3>
        <span v-if="form.mode === 'edit-record'" class="badge badge-outline mono">{{ form.recordId }}</span>
        <span style="flex:1" />
        <button class="btn btn-ghost btn-icon" @click="closeEditor()" aria-label="关闭">✕</button>
      </div>

      <div class="modal-body">
        <!-- 左：表单 -->
        <div>
          <div class="form-field">
            <label>记录类型</label>
            <div class="seg">
              <button
                v-for="opt in kindOptions"
                :key="opt.value"
                :class="{ active: form.kind === opt.value }"
                @click="setKind(opt.value)"
              >
                {{ opt.label }}
              </button>
            </div>
            <div v-if="form.kind === 'swipe'" class="seg" style="margin-top:7px">
              <button :class="{ active: form.phase === 'in' }" @click="form.phase = 'in'">上车刷卡（起点）</button>
              <button :class="{ active: form.phase === 'out' }" @click="form.phase = 'out'">下车刷卡（终点）</button>
            </div>
            <div class="form-hint">上车记录/上车刷卡是行程起点；下车记录/下车刷卡是终点，需与同线路起点配对。</div>
          </div>

          <div class="form-field">
            <label>发生时间（精确到秒，用于 60 分钟卡点判定）</label>
            <input v-model="form.time" type="datetime-local" step="1" />
            <div class="form-hint">样例边界时间精确到秒：如 10:55:00 与 12:10:01。</div>
          </div>

          <div class="form-field">
            <label>线路</label>
            <select v-model="form.lineId" @change="onLineChange">
              <option v-for="l in LINES" :key="l.id" :value="l.id">{{ l.fullName }}</option>
            </select>
          </div>

          <div class="form-field">
            <label>站点</label>
            <select v-model="form.stopId">
              <option v-for="s in getLine(form.lineId).stops" :key="s.id" :value="s.id">
                {{ s.name }}{{ getLine(form.lineId).fareMode === 'zone' ? `（${s.zone}区）` : '' }}
              </option>
            </select>
          </div>

          <div class="form-field">
            <label>备注（可选）</label>
            <textarea v-model="form.note" rows="2" placeholder="例如：乘客申诉实际下车时间…"></textarea>
          </div>

          <div class="issue-banner teal" style="margin:0">
            🔎 右侧是<strong>尚未写入</strong>的实时预览：引擎用草稿重算全部行程，列出会连带变动的每一笔钱与条款。
            应用后才会进入操作历史，可一键撤销恢复原明细。
          </div>
        </div>

        <!-- 右：影响预览 -->
        <div class="preview-pane">
          <h4>
            👀 连带影响预览
            <span class="badge" :class="previewDiff && previewDiff.hasAnyChange ? 'badge-amber' : 'badge-green'">
              {{ previewDiff && previewDiff.hasAnyChange ? `${previewDiff.chargeDiffs.length} 笔收费变动` : '无金额变动' }}
            </span>
          </h4>

          <div class="preview-total">
            <span class="small muted">已确认应收合计</span>
            <span class="pt-old">¥{{ money(previewDiff ? previewDiff.totalBefore : 0) }}</span>
            <span class="pt-arrow">→</span>
            <span class="pt-new">¥{{ money(previewDiff ? previewDiff.totalAfter : 0) }}</span>
          </div>

          <div v-if="previewDiff && previewDiff.resolvedPending.length > 0" class="pending-delta pending-resolve">
            ✅ 将有 {{ previewDiff.resolvedPending.length }} 条待处理记录完成配对：
            <span class="mono">{{ previewDiff.resolvedPending.map((p) => p.recordId).join('、') }}</span>
          </div>
          <div v-if="previewDiff && previewDiff.newPending.length > 0" class="pending-delta">
            ⚠️ 草稿会新产生 {{ previewDiff.newPending.length }} 条待处理记录：
            <span class="mono">{{ previewDiff.newPending.map((p) => p.recordId).join('、') }}</span>
          </div>

          <div class="diff-list" style="margin-top:10px">
            <div v-if="previewDiff && previewDiff.chargeDiffs.length === 0" class="empty-state" style="padding:24px 10px">
              <div class="es-icon">✅</div>
              <p>这次修改不会改变任何已确认收费。</p>
            </div>

            <div
              v-for="d in previewDiff?.chargeDiffs ?? []"
              :key="d.rideId + d.kind"
              class="diff-card"
              :class="'kind-' + d.kind"
            >
              <div class="diff-top">
                <span class="badge" :class="d.kind === 'new' ? 'badge-green' : d.kind === 'removed' ? 'badge-red' : 'badge-amber'">
                  {{ d.kind === 'new' ? '新增收费' : d.kind === 'removed' ? '收费消失' : '金额连带变动' }}
                </span>
                <span class="line-chip" :style="{ minWidth: '32px', background: '#46505e' }">{{ d.lineCode }}</span>
                <span>{{ d.segmentLabel }}</span>
                <span class="diff-amount">
                  <template v-if="d.kind === 'new'">¥{{ money(d.afterAmount ?? 0) }}</template>
                  <template v-else-if="d.kind === 'removed'">¥{{ money(d.beforeAmount ?? 0) }}</template>
                  <template v-else>
                    <span class="tone-info" style="text-decoration:line-through;font-weight:600">¥{{ money(d.beforeAmount ?? 0) }}</span>
                    <span class="df-arrow">→</span>
                    <span :class="(d.afterAmount ?? 0) > (d.beforeAmount ?? 0) ? 'tone-up' : 'tone-down'">
                      ¥{{ money(d.afterAmount ?? 0) }}
                    </span>
                  </template>
                </span>
              </div>
              <div class="diff-fields">
                <div v-for="f in d.changes" :key="f.label" class="diff-field">
                  <span class="df-label">{{ f.label }}</span>
                  <span>
                    <span class="tone-info">{{ f.before }}</span>
                    <span class="df-arrow">→</span>
                    <span :class="diffToneClass(f.tone)">{{ f.after }}</span>
                  </span>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>

      <div class="modal-foot">
        <span class="small muted">预览只反映草稿；点「应用修改」后写入并生成撤销快照。</span>
        <span class="spacer" />
        <button class="btn" @click="closeEditor()">取消</button>
        <button class="btn btn-primary" @click="applyEditor()">应用修改</button>
      </div>
    </div>
  </div>
</template>
