<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { acceptance } from '../state/acceptance'
import { useMediaQuery } from '../composables/useMediaQuery'
import {
  contrastRatio,
  effectiveBackground,
  gradeRatio,
  parseColor,
  rgbKey,
  toSwatch,
  type Grade,
  type RGB,
} from '../lib/contrast'

const props = defineProps<{
  root: HTMLElement | null
  mode: 'normal' | 'contrast'
}>()

interface Swatch {
  label: string
  css: string
  rgb: RGB | null
}

interface MetricRow {
  id: string
  label: string
  probe: string
  found: boolean
  swatches: Swatch[]
  contrast?: { ratio: number; grade: Grade; pair: string }
  drillNote?: string
}

interface CollisionSample {
  label: string
  css: string
  key: string | null
}

const rows = ref<MetricRow[]>([])
const collisionSamples = ref<CollisionSample[]>([])
const collisionOk = ref<boolean | null>(null)
const collectedAt = ref('')
const forcedColors = useMediaQuery('(forced-colors: active)')
const prefersMoreContrast = useMediaQuery('(prefers-contrast: more)')

let debounceTimer: ReturnType<typeof setTimeout> | null = null
let settleTimer: ReturnType<typeof setTimeout> | null = null
let lateTimer: ReturnType<typeof setTimeout> | null = null
let attachedRoot: HTMLElement | null = null

function gradeClass(grade: Grade): string {
  if (grade === 'AAA') return 'grade-aaa'
  if (grade === 'AA') return 'grade-aa'
  if (grade === 'AA 大字/UI') return 'grade-aa-ui'
  return 'grade-fail'
}

function sw(label: string, value: string): Swatch {
  return { label, css: value, rgb: parseColor(value) }
}

function textContrast(el: Element) {
  const cs = getComputedStyle(el)
  const fg = parseColor(cs.color)
  const bg = effectiveBackground(el)
  if (!fg || !bg) return undefined
  const ratio = contrastRatio(fg, bg)
  return { ratio: Math.round(ratio * 100) / 100, grade: gradeRatio(ratio), pair: `文字 ${toSwatch(fg)} 对 底色 ${toSwatch(bg)}` }
}

function find(selector: string): Element | null {
  return props.root?.querySelector(selector) ?? null
}

function colorRow(
  id: string,
  label: string,
  selector: string,
  extract: (el: Element, cs: CSSStyleDeclaration) => Swatch[],
  options: { contrastText?: boolean; drillNote?: string } = {},
): MetricRow {
  const el = find(selector)
  if (!el) {
    return { id, label, probe: selector, found: false, swatches: [], drillNote: options.drillNote }
  }
  const cs = getComputedStyle(el)
  return {
    id,
    label,
    probe: selector,
    found: true,
    swatches: extract(el, cs),
    contrast: options.contrastText ? textContrast(el) : undefined,
    drillNote: options.drillNote,
  }
}

function collectCollision() {
  if (!acceptance.drills.collision) {
    collisionSamples.value = []
    collisionOk.value = null
    return
  }
  const specs: Array<[string, string, string]> = [
    ['主开关轨道背景', '[data-focus-key="switch-main"] .switch-track', 'backgroundColor'],
    ['Vue 标记图形边框', '[data-probe="marker-vue-box"]', 'borderTopColor'],
    ['当前项左侧竖条', '[data-probe="current-bar"]', 'backgroundColor'],
    ['图例·已选框描边（浅底）', '[data-probe="lm-checked-box-light"]', 'stroke'],
    ['键盘焦点环颜色', '[data-probe="focus-token-probe"]', 'outlineColor'],
  ]
  const samples: CollisionSample[] = specs.map(([label, selector, prop]) => {
    const el = find(selector)
    const css = el ? getComputedStyle(el)[prop as keyof CSSStyleDeclaration] as string : '未找到'
    const rgb = parseColor(css)
    return { label, css, key: rgb ? rgbKey(rgb) : null }
  })
  collisionSamples.value = samples
  const keys = samples.map((s) => s.key).filter((k): k is string => !!k)
  collisionOk.value = keys.length === samples.length && new Set(keys).size === 1
}

function collect() {
  if (!props.root) return
  const drill = acceptance.drills
  const stateNote = drill.collision ? '同色演练覆盖了状态令牌' : undefined

  const next: MetricRow[] = [
    colorRow(
      'switch-track',
      '主开关轨道（随开/关变化）',
      '[data-focus-key="switch-main"] .switch-track',
      (_el, cs) => [sw('背景', cs.backgroundColor), sw('边框', cs.borderTopColor)],
      { drillNote: stateNote },
    ),
    colorRow(
      'switch-status',
      '开关状态文字“已开启/已关闭”',
      '[data-probe="switch-status"]',
      (_el, cs) => [sw('文字', cs.color), sw('底色', cs.backgroundColor)],
      { contrastText: true },
    ),
    colorRow(
      'switch-disabled-on',
      '禁用 + 开启开关轨道',
      '[data-focus-key="switch-disabled-on"] .switch-track',
      (_el, cs) => [sw('背景', cs.backgroundColor), sw('边框', cs.borderTopColor)],
      { drillNote: drill.collision ? '同色演练下禁用色也被压平' : undefined },
    ),
    colorRow(
      'marker-vue-box',
      '标记组·Vue 图形框（随选中变化）',
      '[data-probe="marker-vue-box"]',
      (_el, cs) => [sw('填充', cs.backgroundColor), sw('边框', cs.borderTopColor)],
      { drillNote: stateNote },
    ),
    colorRow(
      'marker-core-box',
      '标记组·核心必修（禁用+选中）',
      '[data-probe="marker-core-box"]',
      (_el, cs) => [sw('填充', cs.backgroundColor), sw('边框', cs.borderTopColor)],
    ),
    colorRow(
      'warning-input',
      '警告字段输入框',
      '[data-probe="warning-input"]',
      (_el, cs) => [sw('边框', cs.borderTopColor), sw('文字', cs.color), sw('底色', cs.backgroundColor)],
    ),
    colorRow(
      'warning-box',
      '警告提示盒（触发警告后存在）',
      '[data-probe="warning-message"]',
      (_el, cs) => [sw('底色', cs.backgroundColor), sw('边框', cs.borderTopColor), sw('文字', cs.color)],
      { contrastText: true },
    ),
    colorRow(
      'list-current',
      '清单当前项按钮',
      '[data-probe="list-current"]',
      (_el, cs) => [sw('底色', cs.backgroundColor), sw('边框', cs.borderTopColor)],
      { drillNote: stateNote },
    ),
    colorRow(
      'list-current-title',
      '当前项标题文字',
      '[data-probe="list-current"] .lesson-title',
      (_el, cs) => [sw('文字', cs.color)],
      { contrastText: true },
    ),
    colorRow(
      'current-bar',
      '当前项左侧竖条',
      '[data-probe="current-bar"]',
      (_el, cs) => [sw('背景', cs.backgroundColor)],
      { drillNote: stateNote },
    ),
    colorRow(
      'lm-checked',
      '图例·已选图形（浅底板）',
      '[data-probe="lm-checked-box-light"]',
      (el) => {
        const svgCs = getComputedStyle(el)
        return [sw('fill', svgCs.fill), sw('stroke', svgCs.stroke)]
      },
      { drillNote: drill.iconFillOff ? '填充关闭演练：fill 被强制为 none' : stateNote },
    ),
    colorRow(
      'lm-warning',
      '图例·警告三角（浅底板）',
      '[data-probe="lm-warning-triangle-light"]',
      (_el, cs) => [sw('fill', cs.fill), sw('stroke', cs.stroke)],
      { drillNote: drill.iconFillOff ? '填充关闭演练：三角退化为轮廓' : undefined },
    ),
    colorRow(
      'lm-text-on',
      '短文字图例·“开”',
      '[data-probe="lm-text-on-light"]',
      (_el, cs) => [sw('文字', cs.color), sw('底色', cs.backgroundColor), sw('边框', cs.borderTopColor)],
      { contrastText: true },
    ),
    colorRow(
      'lm-text-warning',
      '短文字图例·“警告”',
      '[data-probe="lm-text-warning-light"]',
      (_el, cs) => [sw('文字', cs.color), sw('底色', cs.backgroundColor), sw('边框', cs.borderTopColor)],
      { contrastText: true },
    ),
    colorRow(
      'focus-probe',
      '焦点环令牌探针（隐藏 1px）',
      '[data-probe="focus-token-probe"]',
      (_el, cs) => [sw('outline 色', cs.outlineColor), sw('宽度', cs.outlineWidth), sw('样式', cs.outlineStyle)],
      { drillNote: drill.systemBorders ? '系统边框演练同步覆盖焦点令牌' : undefined },
    ),
  ]

  // 动态：当前键盘焦点元素
  const active = document.activeElement
  if (active && props.root.contains(active)) {
    const ae = active as HTMLElement
    const cs = getComputedStyle(ae)
    const key = ae.getAttribute('data-focus-key') || ae.tagName.toLowerCase()
    next.push({
      id: 'active-element',
      label: `当前键盘焦点：${key}`,
      probe: 'document.activeElement',
      found: true,
      swatches: [
        sw('outline 色', cs.outlineColor),
        sw('outline 宽', cs.outlineWidth),
        sw('outline 偏移', cs.outlineOffset),
      ],
    })
  }

  // 动态：当前悬停元素（采集瞬间）
  const hovered = props.root.querySelector(':hover')
  if (hovered && hovered !== props.root && props.root.contains(hovered)) {
    const he = hovered as HTMLElement
    const cs = getComputedStyle(he)
    next.push({
      id: 'hover-element',
      label: `采集瞬间悬停：${he.className && typeof he.className === 'string' ? he.className.split(' ')[0] : he.tagName.toLowerCase()}`,
      probe: ':hover',
      found: true,
      swatches: [sw('背景', cs.backgroundColor), sw('边框', cs.borderTopColor), sw('光标', cs.cursor)],
    })
  }

  rows.value = next
  collectCollision()
  collectedAt.value = new Date().toLocaleTimeString('zh-CN', { hour12: false })
}

function scheduleCollect() {
  if (debounceTimer) clearTimeout(debounceTimer)
  // 快速采集一次，尽快反映交互
  debounceTimer = setTimeout(() => {
    void nextTick(collect)
  }, 120)
  // 演练开关会触发 140–180ms 的颜色/边框过渡，过渡结束后再补采一次稳定值，
  // 避免对比度/同色核验读到过渡中间色
  if (settleTimer) clearTimeout(settleTimer)
  settleTimer = setTimeout(collect, 520)
}

function attach(root: HTMLElement | null) {
  if (attachedRoot && attachedRoot !== root) {
    attachedRoot.removeEventListener('focusin', scheduleCollect)
    attachedRoot.removeEventListener('mouseover', scheduleCollect)
  }
  attachedRoot = root
  if (root) {
    root.addEventListener('focusin', scheduleCollect)
    root.addEventListener('mouseover', scheduleCollect)
  }
}

watch(
  () => props.root,
  (root) => {
    attach(root)
    scheduleCollect()
  },
  { immediate: true },
)

watch(acceptance, () => scheduleCollect(), { deep: true })
watch([forcedColors, prefersMoreContrast], () => scheduleCollect())

onMounted(() => {
  scheduleCollect()
  lateTimer = setTimeout(collect, 450)
})

onBeforeUnmount(() => {
  if (debounceTimer) clearTimeout(debounceTimer)
  if (settleTimer) clearTimeout(settleTimer)
  if (lateTimer) clearTimeout(lateTimer)
  attach(null)
})

const modeLabel = computed(() => (props.mode === 'normal' ? '普通视觉栏' : '高对比对照栏'))
</script>

<template>
  <aside class="metrics-panel" :data-metrics-mode="mode">
    <span class="focus-token-probe" data-probe="focus-token-probe" aria-hidden="true"></span>

    <header class="metrics-head">
      <div>
        <h3>本栏实测指标 · {{ modeLabel }}</h3>
        <p>数值全部来自该栏 DOM 的 getComputedStyle 与 WCAG 比值计算，不是写死的展示值。</p>
      </div>
      <button type="button" class="btn btn--tiny" @click="collect">重新采集</button>
    </header>

    <div class="metrics-env">
      <span class="env-chip" :class="{ 'env-chip--on': forcedColors }">
        forced-colors: {{ forcedColors ? 'active（系统高对比）' : 'off' }}
      </span>
      <span class="env-chip" :class="{ 'env-chip--on': prefersMoreContrast }">
        prefers-contrast: {{ prefersMoreContrast ? 'more' : 'default' }}
      </span>
      <span class="metrics-time">最近采集 {{ collectedAt || '—' }}</span>
    </div>

    <div class="metrics-table-wrap">
      <table class="metrics-table">
        <thead>
          <tr>
            <th scope="col">探针元素</th>
            <th scope="col">实测计算样式</th>
            <th scope="col">文字对比度</th>
            <th scope="col">来源 / 备注</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="row in rows" :key="row.id" :class="{ 'row-missing': !row.found }">
            <td class="metrics-probe-cell">
              <span class="metrics-label">{{ row.label }}</span>
              <code class="metrics-selector">{{ row.probe }}</code>
            </td>
            <td>
              <div v-if="row.found" class="swatch-list">
                <span v-for="(s, i) in row.swatches" :key="i" class="swatch-item">
                  <span
                    class="swatch"
                    :style="{ background: s.rgb ? toSwatch(s.rgb) : s.css }"
                    :title="s.css"
                  ></span>
                  <span class="swatch-text">
                    <em>{{ s.label }}</em>
                    <code>{{ s.css }}</code>
                  </span>
                </span>
              </div>
              <span v-else class="metrics-missing">当前状态下该探针未渲染（触发对应状态后会出现）</span>
            </td>
            <td>
              <span v-if="row.contrast" class="contrast-badge" :class="gradeClass(row.contrast.grade)">
                <strong>{{ row.contrast.ratio.toFixed(2) }}:1</strong>
                <span>{{ row.contrast.grade }}</span>
              </span>
              <span v-else class="metrics-dash">—</span>
            </td>
            <td>
              <span class="source-badge source-badge--measured">实测</span>
              <span v-if="row.drillNote" class="drill-note">{{ row.drillNote }}</span>
            </td>
          </tr>
        </tbody>
      </table>
    </div>

    <div v-if="acceptance.drills.collision" class="collision-box" :class="collisionOk ? 'collision-box--ok' : 'collision-box--bad'">
      <h4>状态同色核验</h4>
      <p class="collision-verdict">
        <template v-if="collisionOk === true">✓ 五个状态采样解析为同一 RGB —— 请只靠轮廓 / 图形 / 文字判读。</template>
        <template v-else-if="collisionOk === false">✗ 采样颜色仍有差异（可能有探针处于未渲染状态），点击“重新采集”。</template>
        <template v-else>采集中…</template>
      </p>
      <ul class="collision-samples">
        <li v-for="s in collisionSamples" :key="s.label">
          <span class="swatch swatch--sm" :style="{ background: s.key ? `rgb(${s.key})` : 'repeating-conic-gradient(#ccc 0 25%, #fff 0 50%) 0 0/8px 8px' }"></span>
          <span class="collision-label">{{ s.label }}</span>
          <code>{{ s.css }}</code>
        </li>
      </ul>
    </div>
    <p v-else class="metrics-hint">
      开启顶部「状态同色」演练开关后，这里会自动比对开关轨道、标记框、当前条、图例框与焦点环的实测颜色是否被压成同色。
    </p>
    <p class="metrics-hint">
      操作提示：用 Tab 把焦点移入本栏任意控件、或把鼠标悬停在控件上，面板会自动追加活动元素的 outline / 悬停实测行。
    </p>
  </aside>
</template>
