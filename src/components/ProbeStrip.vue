<script setup lang="ts">
import { computed } from 'vue'
import type { CheckVerdict, ProbeResult } from '../lab/types'

const props = defineProps<{
  result: ProbeResult | null
  check: CheckVerdict | null
}>()

const notable = computed(() =>
  props.result ? props.result.states.filter((s) => s.fate === 'top' || s.fate === 'behind' || s.fate === 'clipped' || s.fate === 'above') : [],
)

const checkClass = computed(() => (props.check?.pass === true ? 'ok' : props.check?.pass === false ? 'bad' : 'wait'))
</script>

<template>
  <div class="probe-strip" aria-live="polite">
    <div class="probe-line">
      <span class="probe-icon" aria-hidden="true">◎</span>
      <div class="probe-text">
        <template v-if="result">
          <p class="probe-summary">{{ result.summary }}</p>
          <div class="fate-chips">
            <span v-for="s in notable" :key="s.id" class="fate" :class="s.fate">
              <i class="fate-dot" :style="{ background: `var(--accent-${s.accent})` }"></i>
              <b>{{ s.name }}</b>
              <em v-if="s.fate === 'top'">盖在最前</em>
              <em v-else-if="s.fate === 'clipped'">被{{ s.clipperName }}裁切</em>
              <em v-else-if="s.fate === 'behind'">叠在{{ s.blockerName }}后面</em>
              <em v-else-if="s.fate === 'above'">在{{ result.topName }}之后</em>
            </span>
          </div>
        </template>
        <p v-else class="probe-empty">把鼠标移到舞台里的交叠处 —— 这里用 <code>elementsFromPoint</code> 报告该点<strong>实际</strong>盖在最前的元素；区分「被裁切」和「叠在后面」，滚动后自动重算。</p>
      </div>
    </div>

    <div class="check-line" :class="checkClass">
      <span class="check-badge">检查判定</span>
      <template v-if="check">
        <span class="check-icon">{{ check.pass === true ? '✓' : check.pass === false ? '✗' : '…' }}</span>
        <span class="check-detail">{{ check.detail }}</span>
      </template>
      <span v-else class="check-detail">正在测量检查点…</span>
    </div>
  </div>
</template>

<style scoped>
.probe-strip { margin-top: 10px; border: 1px solid var(--line); border-radius: 14px; background: #fff; overflow: hidden; box-shadow: 0 1px 2px rgba(15, 23, 42, .04); }
.probe-line { display: flex; gap: 10px; padding: 10px 12px; }
.probe-icon { flex: none; width: 26px; height: 26px; border-radius: 50%; background: var(--brand-soft); color: var(--brand-dark); display: grid; place-items: center; font-size: 15px; }
.probe-text { min-width: 0; flex: 1; }
.probe-summary { margin: 0; font-size: 12.5px; font-weight: 650; line-height: 1.55; color: var(--ink); }
.probe-empty { margin: 0; font-size: 12px; line-height: 1.6; color: var(--ink-faint); }
.probe-empty code { font-family: var(--mono); font-size: 11px; background: var(--bg-soft); padding: 1px 5px; border-radius: 5px; color: var(--brand-dark); }
.fate-chips { display: flex; flex-wrap: wrap; gap: 5px; margin-top: 7px; }
.fate { display: inline-flex; align-items: center; gap: 5px; font-size: 11px; border-radius: 999px; padding: 2px 9px 2px 7px; border: 1px solid var(--line); background: var(--bg-soft); color: var(--ink-soft); }
.fate b { font-weight: 750; color: var(--ink); }
.fate em { font-style: normal; color: var(--ink-faint); }
.fate-dot { width: 7px; height: 7px; border-radius: 50%; }
.fate.top { background: #ecfdf5; border-color: #a7f3d0; }
.fate.top em { color: #047857; font-weight: 700; }
.fate.clipped { background: #fff1f2; border-color: #fecdd3; }
.fate.clipped em { color: #be123c; font-weight: 700; }
.fate.behind { background: #fffbeb; border-color: #fde68a; }
.fate.behind em { color: #b45309; font-weight: 700; }
.fate.above { background: #f8fafc; }
.check-line { display: flex; align-items: center; gap: 8px; padding: 8px 12px; border-top: 1px solid var(--line); font-size: 12px; line-height: 1.5; }
.check-line.ok { background: #ecfdf5; }
.check-line.ok .check-icon { color: #047857; }
.check-line.bad { background: #fff7ed; }
.check-line.bad .check-icon { color: #c2410c; }
.check-line.wait { background: var(--bg-soft); }
.check-badge { flex: none; font-size: 10.5px; font-weight: 800; letter-spacing: .04em; color: #fff; background: var(--ink); border-radius: 6px; padding: 2px 7px; }
.check-line.ok .check-badge { background: #059669; }
.check-line.bad .check-badge { background: #ea580c; }
.check-icon { font-size: 14px; font-weight: 900; }
.check-detail { color: var(--ink-soft); min-width: 0; }
.check-line.ok .check-detail { color: #065f46; font-weight: 650; }
.check-line.bad .check-detail { color: #9a3412; font-weight: 650; }

/* 窄屏：判断条变成贴底停靠坞，保证“样例 + 判断结果”同屏 */
@media (max-width: 720px) {
  .probe-strip {
    position: sticky;
    bottom: 8px;
    z-index: 45;
    margin-top: 8px;
    box-shadow: 0 12px 32px -10px rgba(15, 23, 42, 0.45);
  }
  .probe-line { padding: 8px 10px; gap: 8px; }
  .probe-icon { width: 22px; height: 22px; font-size: 13px; }
  .probe-summary { font-size: 11.5px; line-height: 1.5; }
  .probe-empty { font-size: 11px; line-height: 1.5; }
  .fate-chips { display: none; }
  .check-line { padding: 7px 10px; font-size: 11px; gap: 6px; }
}
</style>
