<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, useTemplateRef } from 'vue'
import ArticleReader from './components/ArticleReader.vue'
import ControlPanel from './components/ControlPanel.vue'
import OutlinePanel from './components/OutlinePanel.vue'
import StatusPanel from './components/StatusPanel.vue'
import { mainDoc, previewDoc, shortDoc } from './data/article'
import { scenarios } from './data/scenarios'
import type {
  ActiveAnchor,
  HeadMetrics,
  LabSettings,
  Phase,
  ReaderId,
  ReaderMetrics,
} from './lib/types'

interface ReaderApi {
  scrollToPart(partId: string, intra?: number): ActiveAnchor | null
  remeasure(restore?: boolean): void
  publish(): void
  getMetrics(): ReaderMetrics | null
}

const DEFAULT_SETTINGS: LabSettings = {
  docId: 'main',
  readerWidth: null,
  headL1: 48,
  headL2: 40,
  previewOffset: 0,
  guard: true,
  introOpen: false,
}

const settings = reactive<LabSettings>({ ...DEFAULT_SETTINGS })
const mainReader = useTemplateRef<ReaderApi>('mainReader')
const previewReader = useTemplateRef<ReaderApi>('previewReader')

const mainMetrics = ref<ReaderMetrics | null>(null)
const previewMetrics = ref<ReaderMetrics | null>(null)
/** 存进 history 前先拍平成纯对象，避免 Vue 的响应式代理无法被结构化克隆。 */
function plainAnchor(anchor: ActiveAnchor | null): ActiveAnchor | null {
  if (!anchor) return null
  return {
    docId: anchor.docId,
    partId: anchor.partId,
    intra: anchor.intra,
    scrollTop: anchor.scrollTop,
  }
}

const mainAnchor = ref<ActiveAnchor | null>(null)
const previewAnchor = ref<ActiveAnchor | null>(null)
const selectedId = ref<string | null>(null)
const activeScenario = ref<string | null>(null)
const helpOpen = ref(false)
const toast = ref('')

const currentDoc = computed(() => (settings.docId === 'short' ? shortDoc : mainDoc))
const previewHeight = 300
/** 正文滚动区高度跟随窗口：窗口变矮时视口变小，叠层占比变大，防遮挡阈值更早生效。 */
const mainHeight = ref(600)

function syncMainHeight() {
  const next = Math.round(Math.min(680, Math.max(380, window.innerHeight * 0.62)))
  mainHeight.value = next
}

const mainPhases = computed(() => {
  const map: Record<string, Phase> = {}
  for (const head of mainMetrics.value?.heads ?? []) map[head.id] = head.phase
  return map
})

const outlineParts = computed(() => currentDoc.value.chapters.flatMap(c => c.parts))
const activePartIndex = computed(() => {
  const id = mainAnchor.value?.partId
  return id ? outlineParts.value.findIndex(p => p.id === id) : -1
})

const totalHeadCount = computed(() => (mainMetrics.value?.heads.length ?? 0) + (previewMetrics.value?.heads.length ?? 0))

let toastTimer = 0
function say(message: string) {
  toast.value = message
  window.clearTimeout(toastTimer)
  toastTimer = window.setTimeout(() => (toast.value = ''), 2400)
}

const raf = () =>
  new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))

function ensureReaderVisible(docId: ReaderId) {
  const shell = document.querySelector<HTMLElement>(`[data-reader-id="${docId}"]`)
  if (!shell) return
  const rect = shell.getBoundingClientRect()
  const margin = 12
  if (rect.top < margin) {
    window.scrollBy({ top: rect.top - margin, behavior: 'auto' })
  } else if (rect.bottom > window.innerHeight - margin && rect.top > margin) {
    const delta = Math.min(rect.bottom - (window.innerHeight - margin), rect.top - margin)
    if (delta > 0) window.scrollBy({ top: delta, behavior: 'auto' })
  }
}

function hashFor(docId: ReaderId, partId: string) {
  return docId === 'preview' ? `#preview/${partId}` : `#${partId}`
}

function pushAnchor(anchor: ActiveAnchor) {
  const url = hashFor(anchor.docId, anchor.partId)
  history.pushState({ anchor }, '', url)
}

/** 跳节：滚动到“节标题完整露在叠层之下”的位置，并记入浏览历史。 */
function jump(docId: ReaderId, partId: string, intra = 0, record = true) {
  const api = docId === 'main' ? mainReader.value : previewReader.value
  if (!api) return
  const anchor = api.scrollToPart(partId, intra)
  if (!anchor) {
    say(`未找到小节 ${partId}`)
    return
  }
  if (docId === 'main') mainAnchor.value = anchor
  else previewAnchor.value = anchor
  ensureReaderVisible(docId)
  if (record) pushAnchor(anchor)
}

function restoreAnchor(anchor: ActiveAnchor | null) {
  if (!anchor) {
    const api = mainReader.value
    if (api) {
      const port = document.querySelector<HTMLElement>('[data-reader-id="main"] .reader-scroll')
      if (port) port.scrollTop = 0
      api.publish()
    }
    const previewPort = document.querySelector<HTMLElement>('[data-reader-id="preview"] .reader-scroll')
    if (previewPort) previewPort.scrollTop = 0
    previewReader.value?.publish()
    return
  }
  jump(anchor.docId, anchor.partId, anchor.intra, false)
}

function parseHash(): ActiveAnchor | null {
  const raw = location.hash.replace(/^#/, '')
  if (!raw) return null
  const [docPart, part] = raw.includes('/') ? raw.split('/') : [raw, null]
  const docId: ReaderId = docPart === 'preview' ? 'preview' : 'main'
  const partId = part ?? docPart
  return { docId, partId, intra: 0, scrollTop: 0 }
}

/** 展开/收起上方说明后，把正文区留在屏幕上的同一位置，并回到原小节。 */
async function toggleIntro(next?: boolean) {
  const shell = document.querySelector<HTMLElement>('[data-reader-id="main"]')
  const beforeTop = shell?.getBoundingClientRect().top ?? 0
  const anchor = mainAnchor.value
  settings.introOpen = next ?? !settings.introOpen
  await nextTick()
  await raf()
  const afterTop = shell?.getBoundingClientRect().top ?? 0
  const delta = afterTop - beforeTop
  if (delta !== 0) window.scrollBy({ top: delta, behavior: 'auto' })
  if (anchor && anchor.docId === 'main') {
    mainReader.value?.scrollToPart(anchor.partId, anchor.intra)
  }
  say(settings.introOpen ? '已展开说明，正文留在原小节' : '已收起说明，正文留在原小节')
}

function onSettings(patch: Partial<LabSettings>) {
  const docChanged = patch.docId !== undefined && patch.docId !== settings.docId
  Object.assign(settings, patch)
  if (docChanged) {
    selectedId.value = null
    activeScenario.value = null
    mainAnchor.value = null
    previewAnchor.value = null
    // 文档切换后旧的片段锚点已失效，清掉地址里的 hash 与场景标记。
    history.replaceState({ anchor: null }, '', location.pathname)
    nextTick(() => {
      previewReader.value?.publish()
      mainReader.value?.publish()
      // publish 会把 trackAnchor 的首个小节发回来；文档刚切换时不应把旧阅读位置标成当前。
      mainAnchor.value = null
      previewAnchor.value = null
    })
  }
}

const READER_LABEL: Record<ReaderId, string> = { main: '正文滚动区', preview: '预览滚动区' }

function onSelectHead(head: HeadMetrics) {
  if (selectedId.value === head.id) {
    selectedId.value = null
    say('已取消选中')
    return
  }
  selectedId.value = head.id
  say(`已选中「${head.title}」· ${READER_LABEL[head.docId]} · ${head.level === 1 ? '一级标题' : '二级标题'}`)
}

function onHeadJump(docId: ReaderId, partId: string) {
  const part = (docId === 'main' ? currentDoc.value : previewDoc).chapters
    .flatMap(c => c.parts)
    .find(p => p.id === partId)
  if (!part) return
  jump(docId, partId)
  say(`跳到：${part.title}`)
}

function onInspect(partId: string) {
  selectedId.value = `${partId}-h2`
  ensureReaderVisible('main')
}

function stepSection(step: number) {
  const parts = outlineParts.value
  if (!parts.length) return
  const current = activePartIndex.value
  const next = Math.min(parts.length - 1, Math.max(0, current + step))
  const part = parts[next]
  if (!part) return
  jump('main', part.id, 0, true)
  say(`跳到：${part.title}`)
}

async function applyScenario(id: string, announce = true) {
  const scenario = scenarios.find(s => s.id === id)
  if (!scenario) return
  Object.assign(settings, { ...DEFAULT_SETTINGS, ...scenario.settings, introOpen: settings.introOpen })
  activeScenario.value = scenario.id
  selectedId.value = scenario.selectHead ?? null
  mainAnchor.value = null
  previewAnchor.value = null
  await nextTick()
  await raf()
  // 重置两个滚动区，再复现场景要求的落点。
  const mainPort = document.querySelector<HTMLElement>('[data-reader-id="main"] .reader-scroll')
  if (mainPort) mainPort.scrollTop = 0
  const previewPort = document.querySelector<HTMLElement>('[data-reader-id="preview"] .reader-scroll')
  if (previewPort) previewPort.scrollTop = 0
  mainReader.value?.remeasure(false)
  previewReader.value?.remeasure(false)
  if (scenario.scrollMainTo) {
    jump('main', scenario.scrollMainTo, 0, false)
  }
  if (scenario.scrollPreviewTo) {
    jump('preview', scenario.scrollPreviewTo, 0, false)
  }
  mainReader.value?.publish()
  previewReader.value?.publish()
  const shell = document.querySelector<HTMLElement>('[data-reader-id="main"]')
  if (shell) {
    const rect = shell.getBoundingClientRect()
    if (rect.top > window.innerHeight * 0.4 || rect.top < 0) {
      window.scrollBy({ top: rect.top - 24, behavior: 'auto' })
    }
  }
  history.replaceState(
    { anchor: plainAnchor(mainAnchor.value) },
    '',
    `?s=${scenario.id}${scenario.scrollMainTo ? hashFor('main', scenario.scrollMainTo) : ''}`,
  )
  if (announce) say(`场景：${scenario.name}`)
}

async function resetAll() {
  Object.assign(settings, { ...DEFAULT_SETTINGS })
  activeScenario.value = null
  selectedId.value = null
  helpOpen.value = false
  mainAnchor.value = null
  previewAnchor.value = null
  await nextTick()
  for (const id of ['main', 'preview'] as const) {
    const port = document.querySelector<HTMLElement>(`[data-reader-id="${id}"] .reader-scroll`)
    if (port) port.scrollTop = 0
  }
  mainReader.value?.remeasure(false)
  previewReader.value?.remeasure(false)
  mainReader.value?.publish()
  previewReader.value?.publish()
  history.replaceState({ anchor: null }, '', location.pathname)
  say('已重置：默认配置、滚动回到顶部')
}

function toggleGuard() {
  settings.guard = !settings.guard
  say(settings.guard ? '防遮挡阈值：开' : '防遮挡阈值：关')
}

const KEY_HELP = [
  ['J / K', '下一节 / 上一节（正文）'],
  ['↑ / ↓', '大纲内上下移动，Enter 跳节'],
  ['Shift + Enter', '在大纲上选中该节标题'],
  ['N / D / S', '载入窄屏 / 双滚动区 / 短章场景'],
  ['I', '展开或收起上方说明'],
  ['G', '切换防遮挡阈值'],
  ['R', '重置全部'],
  ['?', '显示或隐藏这份键盘说明'],
  ['Esc', '取消选中标题'],
]

function onKeydown(event: KeyboardEvent) {
  if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return
  const target = event.target as HTMLElement | null
  if (target && /^(INPUT|SELECT|TEXTAREA)$/.test(target.tagName)) return
  const key = event.key
  if (key === '?') {
    event.preventDefault()
    helpOpen.value = !helpOpen.value
    return
  }
  if (key === 'Escape') {
    selectedId.value = null
    helpOpen.value = false
    return
  }
  const lower = key.toLowerCase()
  if (lower === 'j') {
    event.preventDefault()
    stepSection(1)
  } else if (lower === 'k') {
    event.preventDefault()
    stepSection(-1)
  } else if (lower === 'n' || lower === 'd' || lower === 's') {
    const id = lower === 'n' ? 'narrow' : lower === 'd' ? 'dual' : 'short'
    event.preventDefault()
    void applyScenario(id)
  } else if (lower === 'i') {
    event.preventDefault()
    void toggleIntro()
  } else if (lower === 'g') {
    event.preventDefault()
    toggleGuard()
  } else if (lower === 'r') {
    event.preventDefault()
    void resetAll()
  }
}

function onPopState(event: PopStateEvent) {
  const state = event.state as { anchor?: ActiveAnchor | null } | null
  if (state && 'anchor' in state) {
    restoreAnchor(state.anchor ?? null)
    return
  }
  restoreAnchor(parseHash())
}

onMounted(async () => {
  window.addEventListener('keydown', onKeydown)
  window.addEventListener('popstate', onPopState)
  window.addEventListener('resize', syncMainHeight)
  syncMainHeight()
  await nextTick()
  await raf()

  const params = new URLSearchParams(location.search)
  const scenarioId = params.get('s')
  const anchor = parseHash()
  if (scenarioId && scenarios.some(s => s.id === scenarioId)) {
    await applyScenario(scenarioId, false)
  }
  if (anchor) {
    jump(anchor.docId, anchor.partId, 0, false)
    history.replaceState({ anchor: plainAnchor(anchor) }, '', location.href)
  } else if (!scenarioId) {
    history.replaceState({ anchor: null }, '', location.href)
  }
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKeydown)
  window.removeEventListener('popstate', onPopState)
  window.removeEventListener('resize', syncMainHeight)
  window.clearTimeout(toastTimer)
})
</script>

<template>
  <div class="app">
    <header class="masthead">
      <div class="masthead-main">
        <p class="kicker mono">STICKY HEADER LAB</p>
        <h1>两级吸顶标题练习台</h1>
        <p class="masthead-sub">
          正文与预览两个独立滚动区。标题按自己的章节范围吸住、推离；点选标题可查看约束区、状态与实际可用范围。
        </p>
      </div>
      <div class="masthead-actions">
        <button class="btn" type="button" :aria-expanded="settings.introOpen" @click="toggleIntro()">
          {{ settings.introOpen ? '收起说明' : '展开上方说明' }}
        </button>
        <button
          class="btn btn-quiet"
          type="button"
          :aria-expanded="helpOpen"
          :aria-pressed="helpOpen"
          @click="helpOpen = !helpOpen"
        >
          键盘说明
        </button>
      </div>
    </header>

    <section v-show="settings.introOpen" class="intro" aria-label="使用说明">
      <div class="intro-grid">
        <div>
          <h2>这个练习在做什么</h2>
          <p>
            每章有一个章节盒，每节有一个小节盒。一级标题贴滚动区上沿，二级标题让出本章一级标题的实测高度；
            盒子的下沿越过吸顶线时，标题被真实推走，而不是被后画的标题盖住。
          </p>
          <p>
            选中标题后：蓝色虚线框是它的<b>约束盒</b>；右侧轨道上灰色长块是约束盒在可滚动范围里的位置，
            绿色短块是<b>可吸顶区间</b>，红线是当前 scrollTop。
          </p>
        </div>
        <div>
          <h2>怎么读状态</h2>
          <ul class="legend">
            <li><span class="phase-chip phase-chip--natural">在原位置</span><span>标题还没贴到吸顶线</span></li>
            <li><span class="phase-chip phase-chip--pinned">已吸住</span><span>停在吸顶线，直到约束盒下沿到来</span></li>
            <li><span class="phase-chip phase-chip--exiting">正在退出</span><span>已被约束盒推出吸顶线，会继续让位</span></li>
          </ul>
          <p class="intro-note">
            叠层（一级 + 二级）超过视口一定比例时，二级标题自动回落到普通流，正文不会被标题堆挡住。
            可用调节面板复现这个切换。
          </p>
        </div>
        <div>
          <h2>键盘</h2>
          <ul class="keymap">
            <li v-for="[key, text] in KEY_HELP" :key="key">
              <span class="keycap mono">{{ key }}</span>
              <span>{{ text }}</span>
            </li>
          </ul>
        </div>
      </div>
    </section>

    <section v-show="helpOpen" class="help-strip" aria-labelledby="help-strip-title">
      <h2 id="help-strip-title">键盘清单</h2>
      <ul class="keymap keymap--row">
        <li v-for="[key, text] in KEY_HELP" :key="key">
          <span class="keycap mono">{{ key }}</span>
          <span>{{ text }}</span>
        </li>
      </ul>
    </section>

    <section class="scenarios" aria-labelledby="scenarios-title">
      <h2 id="scenarios-title">可复现场景</h2>
      <div class="scenario-row">
        <button
          v-for="scenario in scenarios"
          :key="scenario.id"
          type="button"
          class="scenario-card"
          :class="{ 'is-on': activeScenario === scenario.id }"
          :aria-pressed="activeScenario === scenario.id"
          @click="applyScenario(scenario.id)"
        >
          <span class="scenario-key mono">{{ scenario.key }}</span>
          <span class="scenario-name">{{ scenario.name }}</span>
          <span class="scenario-hint">{{ scenario.hint }}</span>
        </button>
        <button type="button" class="scenario-card scenario-card--reset" @click="resetAll">
          <span class="scenario-key mono">R</span>
          <span class="scenario-name">重置</span>
          <span class="scenario-hint">恢复默认宽度、标题高度与滚动位置，清空 URL 里的场景标记。</span>
        </button>
      </div>
    </section>

    <main class="workspace">
      <section class="column column-main" aria-labelledby="main-title">
        <header class="column-head">
          <h2 id="main-title">正文滚动区</h2>
          <span class="column-sub mono">选中标题看可用范围</span>
        </header>
        <ArticleReader
          ref="mainReader"
          :doc="currentDoc"
          doc-id="main"
          label="正文"
          :width="settings.readerWidth"
          :head-l1="settings.headL1"
          :head-l2="settings.headL2"
          :guard="settings.guard"
          :selected-id="selectedId"
          :viewport-height="mainHeight"
          @select-head="onSelectHead"
          @metrics="mainMetrics = $event"
          @anchor="mainAnchor = $event"
          @jump-request="partId => onHeadJump('main', partId)"
        />
        <StatusPanel :metrics="mainMetrics" :selected-id="selectedId" label="正文滚动区状态" />

      </section>

      <section class="column column-side" aria-labelledby="side-title">
        <header class="column-head">
          <h2 id="side-title">调节与检查</h2>
          <span class="column-sub mono">{{ totalHeadCount }} 个标题</span>
        </header>

        <div class="preview-block" :style="{ marginTop: `${settings.previewOffset}px` }">
          <header class="column-head column-head--preview">
            <h2>预览滚动区</h2>
            <span class="column-sub mono">位置偏移 {{ settings.previewOffset }}px</span>
          </header>
          <ArticleReader
            ref="previewReader"
            :doc="previewDoc"
            doc-id="preview"
            label="预览"
            compact
            :width="null"
            :head-l1="settings.headL1"
            :head-l2="settings.headL2"
            :guard="settings.guard"
            :selected-id="selectedId"
            :viewport-height="previewHeight"
            @select-head="onSelectHead"
            @metrics="previewMetrics = $event"
            @anchor="previewAnchor = $event"
            @jump-request="partId => onHeadJump('preview', partId)"
          />
          <StatusPanel :metrics="previewMetrics" :selected-id="selectedId" label="预览滚动区状态" />
        </div>

        <ControlPanel
          :settings="settings"
          :main-scroll="mainMetrics?.scrollTop ?? 0"
          :preview-scroll="previewMetrics?.scrollTop ?? 0"
          @update:settings="onSettings"
          @reset="resetAll"
        />

        <OutlinePanel
          :doc="currentDoc"
          :active-part-id="mainAnchor?.partId ?? null"
          :selected-id="selectedId"
          :head-phases="mainPhases"
          @jump="partId => jump('main', partId)"
          @inspect="onInspect"
        />

      </section>
    </main>

    <footer class="foot">
      <p>
        场景可在地址里复现：<code class="mono">?s=narrow</code> / <code class="mono">?s=dual</code> /
        <code class="mono">?s=short</code>；跳节落点写成 <code class="mono">#preview/v1-2</code> 这样的片段。
      </p>
    </footer>

    <div v-if="toast" class="toast" role="status">{{ toast }}</div>
  </div>
</template>
