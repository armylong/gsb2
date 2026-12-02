<script setup lang="ts">
import { computed, ref } from 'vue'
import { useStore, type PendingCorrection } from '../store/useStore'
import type { CoreMarker } from '../domain/types'

const store = useStore()
const { state, segmentById, previewSegmentDepth, previewBoxDirection, applyPending } = store

const segId = ref(state.segments[0]?.id ?? '')
const fromInput = ref('')
const toInput = ref('')
const error = ref('')
const affected = ref<CoreMarker[]>([])
const pending = ref<PendingCorrection | null>(null)
const directionPreview = ref<{ boxId: string; affected: CoreMarker[]; pending: PendingCorrection } | null>(null)

const selectedSeg = computed(() => segmentById(segId.value))

function syncInputs() {
  const s = selectedSeg.value
  if (s) {
    fromInput.value = String(s.from)
    toInput.value = String(s.to)
  }
  error.value = ''
  affected.value = []
  pending.value = null
}

function buildDepthPreview() {
  error.value = ''
  pending.value = null
  affected.value = []
  const from = Number(fromInput.value)
  const to = Number(toInput.value)
  if (!Number.isFinite(from) || !Number.isFinite(to)) {
    error.value = '请输入数字深度'
    return
  }
  const res = previewSegmentDepth(segId.value, { from, to })
  if (!res.ok) {
    error.value = res.error ?? '参数无效'
    return
  }
  affected.value = res.affected
  pending.value = res.pending
}

function confirmDepth() {
  if (!pending.value) return
  applyPending(pending.value)
  pending.value = null
  affected.value = []
  syncInputs()
}

function buildDirectionPreview(boxId: string, direction: 'ltr' | 'rtl') {
  const res = previewBoxDirection(boxId, direction)
  directionPreview.value = { boxId, affected: res.affected, pending: res.pending }
}

function confirmDirection() {
  if (!directionPreview.value) return
  applyPending(directionPreview.value.pending)
  directionPreview.value = null
}

const statusText: Record<CoreMarker['status'], string> = {
  ok: '有效',
  uncertain: '不确定',
  invalid: '失效',
}
</script>

<template>
  <section class="panel">
    <h2>更正记录（先看受波及标记，再应用）</h2>

    <div class="block">
      <h3>1. 更正某段的上下端深度</h3>
      <div class="form-row">
        <div class="field grow">
          <label for="seg-select">选择段</label>
          <select id="seg-select" v-model="segId" @change="syncInputs">
            <option v-for="s in state.segments" :key="s.id" :value="s.id">
              {{ s.id }}（{{ s.from.toFixed(2) }}–{{ s.to.toFixed(2) }} m）
            </option>
          </select>
        </div>
        <div class="field">
          <label for="from-in">浅端 m</label>
          <input id="from-in" v-model="fromInput" inputmode="decimal" />
        </div>
        <div class="field">
          <label for="to-in">深端 m</label>
          <input id="to-in" v-model="toInput" inputmode="decimal" />
        </div>
        <button @click="buildDepthPreview">预览影响</button>
      </div>
      <p v-if="error" class="error-text">{{ error }}</p>

      <div v-if="pending" class="preview">
        <p class="secondary">即将应用：{{ pending.description }}</p>
        <p v-if="affected.length === 0" class="ok-text">
          现有标记均不受波及，应用后全部保留。
        </p>
        <div v-else>
          <p class="warn-text">以下 {{ affected.length }} 个标记会失效或变为不确定（未列出的旧标记原样保留）：</p>
          <ul>
            <li v-for="m in affected" :key="m.id">
              <span class="tag" :class="m.status">{{ statusText[m.status] }}</span>
              <strong>{{ m.label }}</strong>
              <span class="muted">— {{ m.reason }}</span>
            </li>
          </ul>
        </div>
        <div class="form-row" style="margin-top: 8px">
          <button class="primary" @click="confirmDepth">确认应用</button>
          <button @click="pending = null; affected = []">取消</button>
        </div>
      </div>
    </div>

    <div class="block">
      <h3>2. 更正箱格排放方向</h3>
      <div v-for="box in state.boxes" :key="box.id" class="dir-row">
        <span>{{ box.name }}（当前：{{ box.direction === 'rtl' ? '从右往左' : '从左往右' }}）</span>
        <div class="form-row">
          <button
            :disabled="box.direction === 'ltr'"
            @click="buildDirectionPreview(box.id, 'ltr')"
          >改为从左往右</button>
          <button
            :disabled="box.direction === 'rtl'"
            @click="buildDirectionPreview(box.id, 'rtl')"
          >改为从右往左</button>
        </div>
      </div>
      <div v-if="directionPreview" class="preview">
        <p class="secondary">即将应用：{{ directionPreview.pending.description }}</p>
        <p v-if="directionPreview.affected.length === 0" class="ok-text">
          方向只影响视觉排列，不改变任何深度；现有标记全部保留。
        </p>
        <ul v-else>
          <li v-for="m in directionPreview.affected" :key="m.id">
            <span class="tag" :class="m.status">{{ statusText[m.status] }}</span>
            <strong>{{ m.label }}</strong>
            <span class="muted">— {{ m.reason }}</span>
          </li>
        </ul>
        <div class="form-row" style="margin-top: 8px">
          <button class="primary" @click="confirmDirection">确认应用</button>
          <button @click="directionPreview = null">取消</button>
        </div>
      </div>
    </div>

    <div class="block" v-if="state.corrections.length">
      <h3>已应用的更正（最近 {{ state.corrections.length }} 条）</h3>
      <ul class="history">
        <li v-for="c in state.corrections" :key="c.id">
          <span class="muted">{{ new Date(c.at).toLocaleTimeString('zh-CN') }}</span>
          {{ c.description }}
        </li>
      </ul>
    </div>
  </section>
</template>

<style scoped>
.block {
  border-top: 1px solid var(--gridline);
  padding-top: 12px;
  margin-top: 12px;
}
.block:first-child {
  border-top: none;
  padding-top: 0;
  margin-top: 0;
}
h3 {
  font-size: 13px;
  margin: 0 0 8px;
  color: var(--text-secondary);
}
.grow {
  flex: 1 1 160px;
}
.preview {
  margin-top: 10px;
  padding: 10px 12px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--surface-2);
}
.preview ul {
  margin: 6px 0;
  padding-left: 18px;
  display: grid;
  gap: 6px;
}
.ok-text {
  color: var(--good);
  font-size: 13px;
}
.warn-text {
  color: var(--serious);
  font-size: 13px;
  margin: 4px 0;
}
.dir-row {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 10px;
  padding: 6px 0;
  flex-wrap: wrap;
}
.history {
  margin: 0;
  padding-left: 18px;
  font-size: 13px;
  display: grid;
  gap: 4px;
}
</style>
