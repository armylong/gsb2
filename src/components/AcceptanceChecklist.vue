<script setup lang="ts">
import { computed, ref } from 'vue'

/** 总体验收清单，勾选状态持久化到 localStorage。 */
const ITEMS = [
  '两栏联动：在任一栏操作开关 / 标记 / 字段 / 清单，另一栏得到相同结果',
  '窄屏切换：≤1079px 用顶部切换器轮换两栏，滚动位置与焦点各自恢复',
  '四状态可分：勾选、不可用、键盘焦点、悬停各有轮廓 / 图形 / 文字线索',
  '组合可读：已选+焦点+悬停、禁用+选中同时发生时仍能判断选没选',
  '同色预设：状态颜色压平后，靠旋钮位置、对勾、文字与外环判读',
  '关图标填充：实心图形变轮廓后，图例仍可识别',
  '边框系统色：边框变 CanvasText 后控件边界与焦点环仍清楚',
  '字号与明暗：12px 图形在白 / 深底板上均可辨',
  '真实高对比：DevTools 强制 forced-colors: active 后整页令牌切换、徽章翻转',
  '纯键盘流程：Tab / Shift+Tab / Space / Enter 可完成全部示例',
  '指标可信：MetricsPanel 的颜色与对比度随真实状态变化，数值来自 getComputedStyle',
]

const STORAGE_KEY = 'hc-acceptance-master-checklist-v1'
const checks = ref<boolean[]>(ITEMS.map(() => false))
try {
  const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null') as unknown
  if (Array.isArray(saved) && saved.length === ITEMS.length && saved.every((v) => typeof v === 'boolean')) {
    checks.value = saved as boolean[]
  }
} catch {
  // 存储不可用时使用全未勾选
}

const done = computed(() => checks.value.filter(Boolean).length)
const percent = computed(() => Math.round((done.value / ITEMS.length) * 100))

function toggle(i: number) {
  checks.value[i] = !checks.value[i]
  localStorage.setItem(STORAGE_KEY, JSON.stringify(checks.value))
}
</script>

<template>
  <section class="checklist-card">
    <header class="checklist-head">
      <h3>总体验收清单</h3>
      <span class="checklist-progress-text">{{ done }} / {{ ITEMS.length }} · {{ percent }}%</span>
    </header>
    <div class="progress-track" role="progressbar" :aria-valuenow="percent" aria-valuemin="0" aria-valuemax="100" aria-label="验收完成进度">
      <span class="progress-fill" :style="{ width: `${percent}%` }"></span>
    </div>
    <ul class="master-check-list">
      <li v-for="(text, i) in ITEMS" :key="i">
        <label class="master-check-label">
          <input type="checkbox" :checked="checks[i]" @change="toggle(i)" />
          <span class="legend-check-box" aria-hidden="true">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.6" stroke-linecap="round" stroke-linejoin="round">
              <path d="M20 6 9 17l-5-5" />
            </svg>
          </span>
          <span>{{ text }}</span>
        </label>
      </li>
    </ul>
  </section>
</template>
