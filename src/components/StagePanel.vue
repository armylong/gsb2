<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue'
import type {
  ControlKey,
  DerivedKey,
  DerivedValues,
  ImpactMark,
  LayerId,
  StageConfig,
  StageMetrics,
} from '../types'
import type { Preset } from '../lib/presets'
import { useStageController, deriveConfig, deriveFromMetrics, type StageController } from '../composables/useStage'
import { buildVerifyRows, allRowsVerified } from '../lib/verify'
import { ALL_CONTROL_KEYS } from '../lib/presets'
import StageCanvas from './StageCanvas.vue'
import ExplainPanel from './ExplainPanel.vue'
import ControlPanel from './ControlPanel.vue'
import AlignRuler from './AlignRuler.vue'

const props = defineProps<{
  mode: 'live' | 'reference'
  title: string
  subtitle: string
  controller: StageController
  resetConfig: StageConfig
}>()

const emit = defineEmits<{
  (e: 'pin'): void
}>()

const {
  id,
  config,
  canUndo,
  canRedo,
  historyDepth,
  beginBatch,
  batchMutate,
  endBatch,
  commit,
  replaceAll,
  undo: undoCtrl,
  redo: redoCtrl,
} = props.controller

const selected = ref<LayerId>('inner')
const metrics = ref<StageMetrics | null>(null)
const impact = reactive<Partial<Record<DerivedKey, ImpactMark>>>({})
const impactBase = ref<DerivedValues | null>(null)

const verifyRows = computed(() => (metrics.value ? buildVerifyRows(config, metrics.value) : []))
const verifyOk = computed(() => allRowsVerified(verifyRows.value))

function onMetrics(m: StageMetrics) {
  metrics.value = m
  if (!impactBase.value) return
  const now = deriveFromMetrics(config, m)
  const base = impactBase.value
  const keys: DerivedKey[] = [
    'rootFontPx',
    'cardFontPx',
    'innerFontPx',
    'padLeftPx',
    'padRightPx',
    'cardContentWidth',
  ]
  for (const k of keys) {
    const from = base[k]
    const to = now[k]
    if (Number.isFinite(from) && Number.isFinite(to) && Math.abs(to - from) >= 0.05) {
      impact[k] = { from, to, delta: Math.round((to - from) * 100) / 100 }
    } else {
      delete impact[k]
    }
  }
}

function armImpact(base?: DerivedValues) {
  impactBase.value = base ?? deriveConfig(config)
  for (const k of Object.keys(impact) as DerivedKey[]) delete impact[k]
}

// App 层的案例库按钮 / 快照按钮直接调用 controller（不经过本面板的事件处理）。
// 监听 lastLabel：整批替换入栈后，历史栈顶就是「改动前快照」，用它补影响基线，
// 保证从案例库载入 A/B 时同样会标出受影响的值。
watch(
  () => props.controller.lastLabel.value,
  (label) => {
    if (!label || label === '撤销' || label === '重做') return
    const prev = props.controller.past.value[props.controller.past.value.length - 1]
    if (prev) armImpact(deriveConfig(prev))
  },
)

function onBeginBatch(label: string, keys: ControlKey[]) {
  armImpact()
  beginBatch(label, keys)
}

function onNumberLive(key: 'rootFontSize' | 'pageWidth', value: number) {
  batchMutate((c) => {
    c[key] = value
  })
}

function onEndBatch() {
  endBatch()
}

const FIELD_LABELS: Record<string, string> = {
  cardFont: '卡片字号',
  innerFont: '内层字号',
  padLeft: '左留白',
  padRight: '右留白',
}

function onCommitExpr(key: 'cardFont' | 'innerFont' | 'padLeft' | 'padRight', text: string) {
  if (config[key] === text) return
  armImpact()
  commit(`修改${FIELD_LABELS[key]}为 ${text}`, [key], (c) => {
    c[key] = text
  })
}

function onLoadPreset(p: Preset) {
  armImpact()
  replaceAll(p.config, `载入案例 ${p.code}「${p.name}」（含多项设定）`, [...ALL_CONTROL_KEYS])
}

function onFill(field: 'cardFont' | 'innerFont' | 'padLeft' | 'padRight', exprText: string) {
  onCommitExpr(field, exprText)
}

function undo() {
  armImpact()
  undoCtrl()
}

function redo() {
  armImpact()
  redoCtrl()
}

function reset() {
  armImpact()
  replaceAll(props.resetConfig, '重置为起点设定（多项）', [...ALL_CONTROL_KEYS])
}

/** 解释里点基准胶囊 / 链节点 → 滚动到对应控件并高亮、聚焦输入 */
function focusControl(key: ControlKey) {
  const el = document.getElementById(`ctrl-${id}-${key}`)
  if (!el) return
  el.scrollIntoView({ behavior: 'smooth', block: 'center' })
  el.classList.remove('ctrl-flash')
  void el.offsetWidth
  el.classList.add('ctrl-flash')
  window.setTimeout(() => el.classList.remove('ctrl-flash'), 1800)
  window.setTimeout(() => {
    const input = el.querySelector<HTMLInputElement>('.expr-input, .number-input')
    input?.focus({ preventScroll: true })
  }, 380)
}
</script>

<template>
  <section
    class="stage-panel"
    :class="mode"
    :data-testid="`stage-panel-${mode}`"
    :data-stage-id="id"
  >
    <header class="panel-head">
      <div class="panel-heading">
        <div class="panel-title-row">
          <h2 class="panel-title">{{ title }}</h2>
          <span class="mode-badge">{{ mode === 'live' ? '实验台 · 可编辑' : '参照框 · 独立' }}</span>
        </div>
        <p class="panel-sub">{{ subtitle }}</p>
      </div>
      <div class="panel-actions">
        <span
          class="verify-pill"
          :class="!metrics ? 'pending' : verifyOk ? 'ok' : 'warn'"
          data-testid="panel-verify-pill"
        >
          <span class="pulse-dot" />
          {{ !metrics ? '浏览器量取中' : verifyOk ? '说明数 = 实测' : '核对有偏差' }}
        </span>
        <button
          class="icon-btn"
          type="button"
          data-testid="undo"
          :disabled="!canUndo"
          :title="canUndo ? `撤销上一步（历史 ${historyDepth} 步）` : '没有可撤销的修改'"
          @click="undo"
        >
          ↶ 撤销<span v-if="historyDepth > 0">（{{ historyDepth }}）</span>
        </button>
        <button
          class="icon-btn"
          type="button"
          data-testid="redo"
          :disabled="!canRedo"
          title="重做"
          @click="redo"
        >
          ↷
        </button>
        <button
          v-if="mode === 'reference'"
          class="icon-btn primary"
          type="button"
          data-testid="pin"
          title="把左侧实验台当前的全部设定复制到这个参照框"
          @click="emit('pin')"
        >
          📌 保留实验台设定
        </button>
        <button class="icon-btn" type="button" data-testid="reset" title="恢复该侧的起点设定" @click="reset">
          重置
        </button>
      </div>
    </header>

    <StageCanvas
      :stage-id="id"
      :config="config"
      :selected="selected"
      @metrics="onMetrics"
      @select="selected = $event"
    />

    <ExplainPanel
      :config="config"
      :metrics="metrics"
      :selected="selected"
      :impact="impact"
      @update:selected="selected = $event"
      @focus-control="focusControl"
    />

    <ControlPanel
      :stage-id="id"
      :config="config"
      :metrics="metrics"
      :impact="impact"
      @begin-batch="onBeginBatch"
      @number-live="onNumberLive"
      @end-batch="onEndBatch"
      @commit-expr="onCommitExpr"
      @load-preset="onLoadPreset"
    />

    <AlignRuler :config="config" :metrics="metrics" @fill="onFill" @focus-control="focusControl" />
  </section>
</template>
