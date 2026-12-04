<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import BreakpointControls from './components/BreakpointControls.vue'
import InspectionPanel from './components/InspectionPanel.vue'
import ResizablePanel from './components/ResizablePanel.vue'
import ScenarioCard from './components/ScenarioCard.vue'
import TierRuler from './components/TierRuler.vue'
import { buildCardCss, tierForWidth, TIER_LABEL } from './lib/card-css'
import { contentFor, type CardRegistry, type CardRuntime } from './lib/registry'
import { SCENARIOS } from './lib/scenarios'
import type {
  Breakpoints,
  ContentSetId,
  FrameId,
  Scenario,
  WorkbenchState,
} from './types'

const STORAGE_KEY = 'cq-workbench-state-v1'

/* ---------------- 工作台状态 ---------------- */
const bp = ref<Breakpoints>({ b1: 420, b2: 640 })
const bpVersion = ref(0)
const contentSet = ref<ContentSetId>('normal')
const outerW = ref(520)
const innerW = ref(340)
const iframeW = ref(600)

const reports = reactive<Partial<Record<FrameId, CardRuntime>>>({})
const locatedKey = ref('')
let locateTimer = 0

const iframeRef = ref<HTMLIFrameElement | null>(null)
const iframeReady = ref(false)
const activeScenario = ref('')
const snapPending = ref<Scenario['snap'] | null>(null)
const fileInput = ref<HTMLInputElement | null>(null)

/** 外层画布实测内容宽度：内层面板的 max 直接以它为准，避免靠固定内边距估算 */
const outerCanvasW = ref(0)

/* ---------------- 注入 @container 卡片样式 ---------------- */
const cssEl = document.createElement('style')
document.head.appendChild(cssEl)
watch(
  bp,
  (v) => {
    cssEl.textContent = buildCardCss(v, 'container')
    bpVersion.value++
  },
  { deep: true, immediate: true },
)

const contentList = computed(() => contentFor(contentSet.value))

/* ---------------- 卡片注册表：测量上报 + 定位 ---------------- */
const registry: CardRegistry = {
  report(r) {
    reports[r.frame] = { ...r }
    runPendingSnap(r)
  },
  locate(frame, cardId) {
    doLocate(frame, cardId)
  },
}

/** 场景①：把边界吸附到某枚卡片的实测内容宽度，保证“刚好相等” */
function runPendingSnap(r: CardRuntime) {
  const snap = snapPending.value
  if (!snap || snap.frame !== r.frame) return
  snapPending.value = null
  const width = Math.round(r.width)
  if (snap.boundary === 'b1') {
    bp.value = { b1: width, b2: Math.max(bp.value.b2, width + 40) }
  } else {
    bp.value = { b1: Math.min(bp.value.b1, width - 40), b2: width }
  }
}

function doLocate(frame: FrameId, cardId: string) {
  locatedKey.value = `${frame}:${cardId}`
  window.clearTimeout(locateTimer)
  if (frame === 'viewport') {
    iframeRef.value?.contentWindow?.postMessage(
      { target: 'cq-control', kind: 'locate' },
      location.origin,
    )
    iframeRef.value?.scrollIntoView({ behavior: 'smooth', block: 'center' })
  } else {
    document
      .querySelector(`[data-frame="${frame}"][data-card-id="${CSS.escape(cardId)}"]`)
      ?.scrollIntoView({ behavior: 'smooth', block: 'center' })
  }
  locateTimer = window.setTimeout(() => (locatedKey.value = ''), 2400)
}

/* ---------------- iframe 对照组通信 ---------------- */
interface ControlMessage {
  source?: string
  target?: string
  kind: 'ready' | 'report' | 'state' | 'locate'
  frame?: FrameId
  width?: number
  hasOverflow?: boolean
  tier?: CardRuntime['tier']
  contentSet?: ContentSetId
}

function snapshot(): WorkbenchState {
  return {
    app: 'cq-workbench',
    version: 1,
    breakpoints: { ...bp.value },
    contentSet: contentSet.value,
    widths: { outer: outerW.value, inner: innerW.value, iframe: iframeW.value },
  }
}

function postStateToIframe() {
  iframeRef.value?.contentWindow?.postMessage(
    { target: 'cq-control', kind: 'state', state: snapshot() },
    location.origin,
  )
}

function onWindowMessage(ev: MessageEvent) {
  if (ev.origin !== location.origin) return
  const data = ev.data as ControlMessage
  if (data.source !== 'cq-control') return
  if (data.kind === 'ready') {
    iframeReady.value = true
    postStateToIframe()
  } else if (data.kind === 'report' && data.frame) {
    reports[data.frame] = {
      frame: data.frame,
      cardId: contentSet.value === 'large' ? 'large-card' : 'normal-card',
      hasOverflow: Boolean(data.hasOverflow),
      width: Math.round(Number(data.width) || 0),
      tier: data.tier ?? 'compact',
      contentSet: data.contentSet ?? contentSet.value,
    }
  }
}

onMounted(() => window.addEventListener('message', onWindowMessage))
onBeforeUnmount(() => window.removeEventListener('message', onWindowMessage))

watch([bp, contentSet, iframeW], postStateToIframe, { deep: true })

/* ---------------- 容器宽度约束 ---------------- */
watch(outerW, () => {
  // 外层收窄时，内层不能超出外层画布的实测宽度
  if (outerCanvasW.value && innerW.value > outerCanvasW.value) {
    innerW.value = outerCanvasW.value
  }
})

/* ---------------- 场景：内置预设 / 保存 / 重开 ---------------- */
function loadScenario(sc: Scenario) {
  activeScenario.value = sc.name
  bp.value = { ...sc.breakpoints }
  contentSet.value = sc.contentSet
  outerW.value = sc.outerWidth
  // 内层宽度先按要求设置；外层画布测量回来后，watch 会自动收回到不溢出的宽度
  innerW.value = sc.innerWidth
  iframeW.value = sc.iframeWidth
  snapPending.value = sc.snap ? { ...sc.snap } : null
  requestAnimationFrame(postStateToIframe)
}

function isWorkbenchState(x: unknown): x is WorkbenchState {
  if (!x || typeof x !== 'object') return false
  const s = x as Record<string, unknown>
  return (
    s.app === 'cq-workbench' &&
    s.version === 1 &&
    typeof (s.breakpoints as Breakpoints)?.b1 === 'number' &&
    typeof (s.breakpoints as Breakpoints)?.b2 === 'number' &&
    typeof (s.widths as WorkbenchState['widths'])?.outer === 'number'
  )
}

function applyState(s: WorkbenchState) {
  bp.value = { ...s.breakpoints }
  contentSet.value = s.contentSet
  outerW.value = s.widths.outer
  innerW.value = s.widths.inner
  iframeW.value = s.widths.iframe
  activeScenario.value = ''
  snapPending.value = null
  requestAnimationFrame(postStateToIframe)
}

let saveTimer = 0
watch(
  [bp, contentSet, outerW, innerW, iframeW],
  () => {
    window.clearTimeout(saveTimer)
    saveTimer = window.setTimeout(() => {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(snapshot()))
    }, 300)
  },
  { deep: true },
)

function exportJson() {
  const blob = new Blob([JSON.stringify(snapshot(), null, 2)], {
    type: 'application/json',
  })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = 'cq-workbench-scenario.json'
  a.click()
  URL.revokeObjectURL(url)
}

function triggerImport() {
  fileInput.value?.click()
}

function onImportFile(e: Event) {
  const input = e.target as HTMLInputElement
  const file = input.files?.[0]
  if (!file) return
  const reader = new FileReader()
  reader.onload = () => {
    try {
      const parsed = JSON.parse(String(reader.result))
      if (!isWorkbenchState(parsed)) throw new Error('bad shape')
      applyState(parsed)
    } catch {
      alert('文件不是本试用台导出的场景 JSON，已忽略。')
    }
  }
  reader.readAsText(file)
  input.value = ''
}

onMounted(() => {
  const raw = localStorage.getItem(STORAGE_KEY)
  if (raw) {
    try {
      const parsed = JSON.parse(raw)
      if (isWorkbenchState(parsed)) applyState(parsed)
    } catch {
      /* 损坏的存档忽略 */
    }
  }
})

/* ---------------- 展示用派生数据 ---------------- */
const activeScenarioObj = computed(() => SCENARIOS.find((s) => s.name === activeScenario.value))

const expectationCheck = computed(() => {
  const sc = activeScenarioObj.value
  if (!sc?.expectations) return null
  const o = reports.outer
  const i = reports.inner
  if (!o || !i) return { done: false, outerOk: false, innerOk: false }
  return {
    done: true,
    outerOk: o.tier === sc.expectations.outer,
    innerOk: i.tier === sc.expectations.inner,
  }
})

const snapEquality = computed(() => {
  const sc = activeScenarioObj.value
  if (!sc?.snap || !reports[sc.snap.frame]) return null
  const r = reports[sc.snap.frame]!
  const boundary = sc.snap.boundary === 'b1' ? bp.value.b1 : bp.value.b2
  return { boundary: sc.snap.boundary, equal: Math.round(r.width) === boundary, width: Math.round(r.width) }
})

const rulerMarkers = computed(() => {
  const out: { label: string; width: number; tone: 'outer' | 'inner' | 'viewport' }[] = []
  if (reports.outer) out.push({ label: '外层', width: reports.outer.width, tone: 'outer' })
  if (reports.inner) out.push({ label: '内层', width: reports.inner.width, tone: 'inner' })
  if (reports.viewport) out.push({ label: '窗口', width: reports.viewport.width, tone: 'viewport' })
  return out
})

function badgeFor(frame: FrameId) {
  const r = reports[frame]
  if (!r) return { text: '测量中…', tone: 'info' as const }
  return {
    text: `${Math.round(r.width)}px · ${TIER_LABEL[r.tier]}`,
    tone: r.hasOverflow ? ('warn' as const) : ('ok' as const),
  }
}

const outerBadge = computed(() => badgeFor('outer'))
const innerBadge = computed(() => badgeFor('inner'))
const viewportBadge = computed(() => badgeFor('viewport'))

const innerMax = computed(() => Math.max(220, outerCanvasW.value || 240))
const controlUrl = `${import.meta.env.BASE_URL}control.html`
</script>

<template>
  <div class="page">
    <header class="hero">
      <h1>容器查询试用台：窄侧栏为什么错用了宽版卡片</h1>
      <p>
        同一个图文卡片放进窄侧栏，却仍按浏览器窗口的宽度排版——因为它用的是
        <code>@media</code>（只认窗口）。本页把卡片改写成 <code>@container</code>（认容器），
        在<strong>不改变浏览器窗口大小</strong>的前提下，只拖动容器宽度，把两种查询方式的差异摆出来。
      </p>
    </header>

    <!-- 1. 边界与素材 -->
    <section class="card">
      <h2><span class="step">1</span>切换边界与素材集</h2>
      <BreakpointControls v-model="bp" />
      <div class="config">
        <div class="config__group" role="group" aria-label="素材集">
          <span class="config__label">素材集：</span>
          <button
            v-for="opt in (['normal', 'large'] as ContentSetId[])"
            :key="opt"
            type="button"
            class="seg"
            :class="{ 'seg--on': contentSet === opt }"
            @click="contentSet = opt"
          >
            {{ opt === 'normal' ? '普通素材' : '大字 / 长标题 / 长按钮' }}
          </button>
        </div>
        <div class="config__group">
          <button type="button" class="btn" @click="exportJson">导出当前场景 JSON</button>
          <button type="button" class="btn" @click="triggerImport">导入并重开</button>
          <input
            ref="fileInput"
            type="file"
            accept="application/json,.json"
            hidden
            @change="onImportFile"
          />
        </div>
      </div>

      <div class="scenarios">
        <span class="config__label">可重开的验收场景：</span>
        <button
          v-for="sc in SCENARIOS"
          :key="sc.name"
          type="button"
          class="chip"
          :class="{ 'chip--on': activeScenario === sc.name }"
          @click="loadScenario(sc)"
        >
          {{ sc.name }}
        </button>
      </div>

      <p v-if="activeScenarioObj" class="scenario-note">
        <strong>当前场景说明：</strong>{{ activeScenarioObj.note }}
      </p>

      <div v-if="expectationCheck" class="verify">
        <template v-if="!expectationCheck.done">
          <span class="verify__item verify--wait">预期核对：等待测量数据…</span>
        </template>
        <template v-else>
          <span class="verify__item" :class="expectationCheck.outerOk ? 'verify--ok' : 'verify--bad'">
            外层预期 {{ TIER_LABEL[activeScenarioObj!.expectations!.outer] }}：
            {{ expectationCheck.outerOk ? '通过' : '不符' }}
          </span>
          <span class="verify__item" :class="expectationCheck.innerOk ? 'verify--ok' : 'verify--bad'">
            内层预期 {{ TIER_LABEL[activeScenarioObj!.expectations!.inner] }}：
            {{ expectationCheck.innerOk ? '通过' : '不符' }}
          </span>
        </template>
        <span v-if="snapEquality" class="verify__item" :class="snapEquality.equal ? 'verify--ok' : 'verify--wait'">
          边界吸附：实测宽度 {{ snapEquality.width }}px {{ snapEquality.equal ? '==' : '≠' }}
          {{ snapEquality.boundary }}
        </span>
      </div>
    </section>

    <!-- 2. 标尺 -->
    <section class="card">
      <h2><span class="step">2</span>区间标尺：眼前的实际宽度命中哪一档</h2>
      <TierRuler :bp="bp" :markers="rulerMarkers" />
      <p class="muted">
        蓝点＝外层容器，橙点＝内层容器，紫点＝对照组窗口。点落在哪个色带，卡片就用哪套布局。
      </p>
    </section>

    <!-- 3. 两组容器 -->
    <section class="card">
      <h2><span class="step">3</span>两组可独立拖宽的容器（@container，认容器不认窗口）</h2>
      <p class="muted">
        外层容器里再嵌一层内层容器，两枚卡片完全相同。内外宽度分属不同档时，各自按自己的容器选布局。
        把手支持鼠标 / 触控拖拽、方向键微调（Shift 加速 10px、PageUp/Down 20px、Home/End 到极值），也可直接输入像素值。
      </p>
      <div class="stage">
        <ResizablePanel
          v-model="outerW"
          :min="280"
          :max="1000"
          label="外层容器"
          :badge="outerBadge.text"
          :badge-tone="outerBadge.tone"
          @measure="outerCanvasW = $event"
        >
          <div class="frame-stack">
            <ScenarioCard
              v-for="item in contentList"
              :key="`outer-${item.id}`"
              :content="item"
              frame="outer"
              :tier="tierForWidth(reports.outer?.width ?? 0, bp)"
              :content-set="contentSet"
              :breakpoints-version="bpVersion"
              :registry="registry"
              :located="locatedKey === `outer:${item.id}`"
            />
            <ResizablePanel
              v-model="innerW"
              :min="220"
              :max="innerMax"
              label="内层嵌套容器"
              :badge="innerBadge.text"
              :badge-tone="innerBadge.tone"
            >
              <ScenarioCard
                v-for="item in contentList"
                :key="`inner-${item.id}`"
                :content="item"
                frame="inner"
                :tier="tierForWidth(reports.inner?.width ?? 0, bp)"
                :content-set="contentSet"
                :breakpoints-version="bpVersion"
                :registry="registry"
                :located="locatedKey === `inner:${item.id}`"
              />
            </ResizablePanel>
          </div>
        </ResizablePanel>
      </div>
    </section>

    <!-- 4. 对照组 -->
    <section class="card">
      <h2><span class="step">4</span>普通对照组：跟着窗口走的 @media 写法</h2>
      <p class="muted">
        下面是一个独立 iframe 窗口，里面的卡片与上面同款，但用 <code>@media</code> 查询
        <strong>它自己的窗口宽度</strong>。拖动的是它的窗口，不是浏览器窗口：当它和外层容器落在不同档，
        排版差异就是事故现场。
      </p>
      <div class="stage">
        <ResizablePanel
          v-model="iframeW"
          :min="300"
          :max="1100"
          label="对照组 iframe 视口"
          :badge="viewportBadge.text"
          :badge-tone="viewportBadge.tone"
        >
          <iframe
            ref="iframeRef"
            :src="controlUrl"
            title="对照组：使用 media 查询的卡片"
            class="control-frame"
          ></iframe>
        </ResizablePanel>
      </div>
      <p v-if="!iframeReady" class="muted">对照组窗口加载中…</p>
    </section>

    <!-- 5. 检查区 -->
    <section class="card">
      <h2><span class="step">5</span>检查区：逐枚卡片的实测宽度、命中区间与挤压状态</h2>
      <InspectionPanel :reports="reports" :bp="bp" :located-key="locatedKey" @locate="doLocate" />
    </section>

    <footer class="foot">
      状态自动保存在浏览器 localStorage（刷新可重开）；导出的 JSON 包含边界与三个容器的独立宽度，可在任意浏览器导入复现。
    </footer>
  </div>
</template>
