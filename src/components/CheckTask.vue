<script setup lang="ts">
import { computed } from 'vue'
import type { CheckTask as Task, CheckVerdict } from '../lab/types'

const props = defineProps<{
  task: Task
  check: CheckVerdict | null
}>()

const stepDone = (i: number) => !!props.task.steps[i]?.done()
const allDone = computed(() => props.task.steps.every((_, i) => stepDone(i)))

function runAll() {
  // 依次执行全部步骤（同步应用，样式立即更新；判定由探针在帧后刷新）
  for (const s of props.task.steps) s.apply()
}
</script>

<template>
  <div class="check-task" :class="{ solved: check?.pass === true }">
    <div class="ct-head">
      <span class="ct-title">🧪 检查情形 · {{ task.title }}</span>
      <button type="button" class="run-all" @click="runAll">一键复现（{{ task.steps.length }} 步）</button>
    </div>
    <p class="ct-goal">{{ task.goal }}</p>
    <ol class="ct-steps">
      <li v-for="(s, i) in task.steps" :key="i" class="ct-step" :class="{ done: stepDone(i) }">
        <span class="step-no">{{ stepDone(i) ? '✓' : i + 1 }}</span>
        <div class="step-text">
          <b>{{ s.label }}</b>
          <em>{{ s.hint }}</em>
        </div>
        <button type="button" class="step-btn" @click="s.apply()">{{ stepDone(i) ? '再执行' : '执行' }}</button>
      </li>
    </ol>
    <div class="ct-verdict" :class="check?.pass === true ? 'pass' : check?.pass === false ? 'fail' : 'pending'">
      <template v-if="check">
        <b>{{ check.pass === true ? '✅ 检查通过' : check.pass === false ? '⏳ 尚未达到' : '🔎 观测中' }}</b>
        <span>{{ check.pass === true ? task.passText : check.pass === false ? task.failText : check.detail }}</span>
      </template>
      <template v-else><span>正在测量检查锚点…</span></template>
    </div>
    <p v-if="allDone && check?.pass !== true" class="ct-note">步骤都已执行，但检查点结果仍不对 —— 看看上方探测条里是「裁切」还是「叠在后面」。</p>
  </div>
</template>

<style scoped>
.check-task { border: 1.5px solid var(--line-strong); border-radius: 14px; padding: 12px; background: linear-gradient(180deg, #ffffff, #fbfdff); }
.check-task.solved { border-color: #6ee7b7; background: linear-gradient(180deg, #f0fdf4, #fff); }
.ct-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.ct-title { font-size: 13px; font-weight: 800; color: var(--ink); }
.run-all { flex: none; border: 0; border-radius: 9px; background: var(--brand); color: #fff; font-size: 12px; font-weight: 750; padding: 7px 12px; cursor: pointer; box-shadow: 0 2px 6px rgba(79, 70, 229, .3); transition: transform .12s, background .15s; }
.run-all:hover { background: var(--brand-dark); }
.run-all:active { transform: translateY(1px); }
.ct-goal { margin: 7px 0 10px; font-size: 12px; line-height: 1.6; color: var(--ink-soft); }
.ct-steps { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 7px; }
.ct-step { display: flex; align-items: center; gap: 9px; border: 1px solid var(--line); background: #fff; border-radius: 11px; padding: 8px 10px; }
.ct-step.done { border-color: #a7f3d0; background: #f0fdf4; }
.step-no { flex: none; width: 22px; height: 22px; border-radius: 50%; background: var(--bg-soft); border: 1.5px solid var(--line-strong); color: var(--ink-soft); font-size: 11.5px; font-weight: 800; display: grid; place-items: center; }
.ct-step.done .step-no { background: #059669; border-color: #059669; color: #fff; }
.step-text { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 1px; }
.step-text b { font-size: 12.5px; color: var(--ink); font-weight: 700; }
.step-text em { font-style: normal; font-size: 11px; color: var(--ink-faint); line-height: 1.45; }
.step-btn { flex: none; border: 1px solid var(--brand); color: var(--brand-dark); background: var(--brand-soft); border-radius: 8px; font-size: 11.5px; font-weight: 750; padding: 5px 11px; cursor: pointer; }
.step-btn:hover { background: var(--brand); color: #fff; }
.ct-verdict { margin-top: 10px; border-radius: 10px; padding: 9px 11px; font-size: 12px; line-height: 1.55; display: flex; flex-direction: column; gap: 2px; }
.ct-verdict b { font-size: 12.5px; }
.ct-verdict span { color: var(--ink-soft); }
.ct-verdict.pass { background: #d1fae5; color: #065f46; }
.ct-verdict.pass span { color: #047857; }
.ct-verdict.fail { background: #ffedd5; }
.ct-verdict.fail b { color: #9a3412; }
.ct-verdict.fail span { color: #9a3412; }
.ct-verdict.pending { background: var(--bg-soft); }
.ct-note { margin: 8px 2px 0; font-size: 11.5px; color: var(--warn); line-height: 1.5; }
</style>
