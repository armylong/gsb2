<script setup lang="ts">
import { computed, reactive, ref } from 'vue'
import type { CaseDef } from '../data/cases'
import type { CheckResult } from '../cascade/verify'
import type { Config, NodeStates } from '../cascade/types'
import { cloneConfig } from '../cascade/engine'
import { evaluateCheck, waitFrames, waitMs } from '../cascade/verify'
import { createInitialStates } from '../data/tree'
import { lab, replaceLiveConfig } from '../state/lab'
import PreviewPane from './PreviewPane.vue'
import RuleGroupBoard from './RuleGroupBoard.vue'

const props = defineProps<{ caseDef: CaseDef }>()

const config = reactive<Config>(cloneConfig(props.caseDef.config))
const states = reactive<NodeStates>(createInitialStates())
const selectedId = ref<string>(props.caseDef.targetId)
const hoverId = ref<string | null>(null)
const paneRef = ref<InstanceType<typeof PreviewPane> | null>(null)

const results = ref<CheckResult[] | null>(null)
const running = ref(false)
const runTick = ref(0)

const paneId = computed(() => `case-${props.caseDef.id}`)
const passCount = computed(() => results.value?.filter((r) => r.pass).length ?? 0)

function resetExperiment(): void {
  const fresh = cloneConfig(props.caseDef.config)
  config.groups.splice(0, config.groups.length, ...fresh.groups)
  Object.assign(states, createInitialStates())
  selectedId.value = props.caseDef.targetId
  hoverId.value = null
  results.value = null
  runTick.value++
}

async function runVerification(): Promise<void> {
  if (running.value) return
  running.value = true
  results.value = null
  const out: CheckResult[] = []
  try {
    for (const check of props.caseDef.checks) {
      // 按检查要求先切换状态（例如激活态），再等样式与 DOM 稳定
      if (check.state) {
        const cur = states[check.nodeId] ?? { active: false, open: false }
        states[check.nodeId] = { ...cur, ...check.state }
      }
      await waitFrames(3)
      await waitMs(80)
      const root = paneRef.value?.getRoot()
      if (root) {
        out.push(evaluateCheck(check, config, states, hoverId.value, root))
      }
    }
    results.value = out
  } finally {
    running.value = false
  }
}

const CASE_TO_PRESET: Record<string, string> = {
  'c-rename': 'pain',
  'c-order': 'order',
  'c-important': 'important',
  'c-where': 'where',
  'c-specificity': 'specificity',
  'c-inherit': 'inherit',
}

function sendToLab(): void {
  replaceLiveConfig(props.caseDef.config, CASE_TO_PRESET[props.caseDef.id] ?? 'custom')
  lab.selectedId = props.caseDef.targetId
  lab.tab = 'lab'
}
</script>

<template>
  <article class="case-runner fade-up" :key="caseDef.id + runTick">
    <header class="case-hero panel">
      <div class="case-hero-text">
        <span class="case-cat" :class="caseDef.category">{{ caseDef.category === 'tricky' ? '类名难猜陷阱' : '浏览器核验样例' }}</span>
        <h2>{{ caseDef.title }}</h2>
        <p class="case-tagline">{{ caseDef.tagline }}</p>
        <p class="case-story">{{ caseDef.story }}</p>
      </div>
      <div class="case-actions">
        <button type="button" class="btn btn-primary btn-verify" :disabled="running" @click="runVerification">
          {{ running ? '核验中…' : '🔍 运行浏览器核验' }}
        </button>
        <button type="button" class="btn" @click="resetExperiment">↺ 恢复试验（还原规则与状态）</button>
        <button type="button" class="btn" @click="sendToLab">→ 送到练习台继续玩</button>
      </div>
    </header>

    <div class="case-grid">
      <div class="case-preview-col">
        <div class="panel case-preview-card">
          <div class="case-preview-head">
            <strong>现场预览</strong>
            <span>点击层切换选中；状态按钮可点开</span>
          </div>
          <PreviewPane
            ref="paneRef"
            :pane-id="paneId"
            :config="config"
            :selected-id="selectedId"
            :states="states"
            :hovered-id="hoverId"
            @select="(id) => (selectedId = id)"
            @hover-change="(id) => (hoverId = id)"
          />
        </div>

        <section class="checks-panel panel">
          <header class="checks-head">
            <h3>标准答案与现场核验</h3>
            <span v-if="results" class="checks-summary" :class="passCount === caseDef.checks.length ? 'all-pass' : 'has-fail'">
              {{ passCount }} / {{ caseDef.checks.length }} 通过
            </span>
          </header>
          <ul class="check-list">
            <li v-for="check in caseDef.checks" :key="check.id" class="check-item">
              <div class="check-main">
                <span class="check-label">{{ check.label }}</span>
                <span v-if="check.state" class="check-state-tag">核验时切换状态：{{ Object.entries(check.state).map(([k, v]) => `${k}=${v}`).join(', ') }}</span>
                <div v-if="results" class="check-detail" :class="results.find((r) => r.check.id === check.id)?.pass ? 'ok' : 'bad'">
                  <span class="check-icon">{{ results.find((r) => r.check.id === check.id)?.pass ? '✓' : '✗' }}</span>
                  {{ results.find((r) => r.check.id === check.id)?.detail }}
                </div>
                <div v-else class="check-pending">点击「运行浏览器核验」，将读取 getComputedStyle 并比对生效规则。</div>
              </div>
            </li>
          </ul>
        </section>
      </div>

      <div class="case-side-col">
        <section class="lesson-panel panel">
          <h3>结论说明</h3>
          <p>{{ caseDef.lesson }}</p>
          <div class="try-hint">
            <strong>🧯 关掉某条规则后直接恢复：</strong>
            <p>{{ caseDef.tryHint }}</p>
          </div>
        </section>
        <section class="case-board panel">
          <RuleGroupBoard :config="config" :selected-id="selectedId" :states="states" :hovered-id="hoverId" />
        </section>
      </div>
    </div>
  </article>
</template>

<style>
.case-runner {
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.case-hero {
  display: flex;
  justify-content: space-between;
  gap: 18px;
  padding: 18px 20px;
  flex-wrap: wrap;
}
.case-hero-text {
  flex: 1;
  min-width: 300px;
  max-width: 860px;
}
.case-cat {
  display: inline-block;
  font-size: 11px;
  font-weight: 900;
  padding: 4px 10px;
  border-radius: 999px;
  margin-bottom: 9px;
}
.case-cat.tricky {
  background: #fef3c7;
  color: #92400e;
  border: 1px solid #fde68a;
}
.case-cat.verify {
  background: var(--accent-soft);
  color: var(--accent-ink);
  border: 1px solid #c7d2fe;
}
.case-hero-text h2 {
  font-size: 20px;
  font-weight: 900;
  letter-spacing: -0.01em;
}
.case-tagline {
  font-size: 13px;
  font-weight: 700;
  color: var(--accent-ink);
  margin-top: 4px;
}
.case-story {
  font-size: 13px;
  color: var(--ink-2);
  margin-top: 8px;
  line-height: 1.75;
}
.case-actions {
  display: flex;
  flex-direction: column;
  gap: 8px;
  align-items: stretch;
  justify-content: flex-start;
  flex: none;
}
.btn-verify {
  font-size: 14px;
  padding: 10px 18px;
}
.case-grid {
  display: grid;
  grid-template-columns: minmax(0, 1.15fr) minmax(380px, 0.85fr);
  gap: 14px;
  align-items: start;
}
.case-preview-col {
  display: flex;
  flex-direction: column;
  gap: 14px;
  min-width: 0;
}
.case-side-col {
  display: flex;
  flex-direction: column;
  gap: 14px;
  min-width: 0;
}
.case-preview-card {
  padding: 14px;
}
.case-preview-head {
  display: flex;
  align-items: baseline;
  gap: 10px;
  margin-bottom: 12px;
}
.case-preview-head strong {
  font-size: 14px;
  font-weight: 900;
}
.case-preview-head span {
  font-size: 11.5px;
  color: var(--ink-3);
}
.checks-panel {
  padding: 14px 16px;
}
.checks-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 10px;
}
.checks-head h3 {
  font-size: 14px;
  font-weight: 900;
}
.checks-summary {
  font-size: 12px;
  font-weight: 900;
  padding: 4px 10px;
  border-radius: 999px;
}
.checks-summary.all-pass {
  background: var(--ok-soft);
  color: var(--ok);
}
.checks-summary.has-fail {
  background: var(--bad-soft);
  color: var(--bad);
}
.check-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 9px;
}
.check-item {
  border: 1px solid var(--line);
  border-radius: 9px;
  padding: 10px 12px;
  background: var(--panel-2);
}
.check-label {
  font-size: 13px;
  font-weight: 700;
  color: var(--ink);
}
.check-state-tag {
  display: inline-block;
  margin-left: 8px;
  font-family: var(--mono);
  font-size: 10.5px;
  color: var(--warn);
  background: var(--warn-soft);
  border-radius: 5px;
  padding: 1px 7px;
}
.check-pending {
  margin-top: 6px;
  font-size: 12px;
  color: var(--ink-4);
}
.check-detail {
  margin-top: 7px;
  font-size: 12px;
  line-height: 1.65;
  border-radius: 7px;
  padding: 7px 10px;
  display: flex;
  gap: 7px;
  align-items: flex-start;
}
.check-detail.ok {
  background: var(--ok-soft);
  color: #065f46;
}
.check-detail.bad {
  background: var(--bad-soft);
  color: #991b1b;
}
.check-icon {
  font-weight: 900;
  flex: none;
}
.lesson-panel {
  padding: 16px;
}
.lesson-panel h3 {
  font-size: 14px;
  font-weight: 900;
  margin-bottom: 8px;
}
.lesson-panel > p {
  font-size: 13px;
  line-height: 1.8;
  color: var(--ink-2);
}
.try-hint {
  margin-top: 12px;
  padding: 11px 13px;
  background: var(--warn-soft);
  border: 1px solid #fde68a;
  border-radius: 10px;
}
.try-hint strong {
  font-size: 12.5px;
  color: var(--warn);
}
.try-hint p {
  margin-top: 4px;
  font-size: 12.5px;
  line-height: 1.7;
  color: #78350f;
}
.case-board {
  padding: 14px;
  max-height: 760px;
  overflow-y: auto;
}
@media (max-width: 1280px) {
  .case-grid {
    grid-template-columns: minmax(0, 1fr);
  }
  .case-board {
    max-height: none;
  }
}
</style>
