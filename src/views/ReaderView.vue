<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { getTheme } from '../data'
import type { GuideVersion, ReadingPosition, SavedRecord } from '../types'
import { getSaved, refreshSaved } from '../offline/store'
import { loadPosition, savePosition } from '../offline/position'
import { publishedVersionOf } from '../offline/publish'
import { loadPinnedVersion, savePinnedVersion } from '../offline/pin'
import { PresenceHeartbeat } from '../offline/presence'
import { netState, fetchManifest, OfflineError } from '../mock/network'
import { mapPosition } from '../offline/reading'
import GuideImage from '../components/GuideImage.vue'

const props = defineProps<{ themeId: string }>()
const router = useRouter()

const theme = getTheme(props.themeId)

interface ReaderState {
  version: number
  manifest: GuideVersion | null
  savedRecord: SavedRecord | null
  fromCache: boolean
  loadError: string | null
}

const state = reactive<ReaderState>({
  version: 1,
  manifest: null,
  savedRecord: null,
  fromCache: false,
  loadError: null,
})
const published = ref(1)
const position = ref<ReadingPosition | undefined>()
const updateNoticeDismissed = ref(false)
const switching = ref(false)
const restoreNote = ref('')
const scrollEl = ref<HTMLElement | null>(null)
const cardRefs = ref<Record<string, HTMLElement | null>>({})
const heartbeat = new PresenceHeartbeat()

const assetMap = computed(() => {
  const m = new Map<string, GuideVersion['assets'][number]>()
  state.manifest?.assets.forEach((a) => m.set(a.id, a))
  return m
})

const hasUpdate = computed(
  () => state.manifest !== null && published.value !== state.version && !updateNoticeDismissed.value,
)

const updateTarget = computed(() => theme?.versions.find((v) => v.version === published.value) ?? null)

const splitSources = computed(() => {
  const map = new Map<string, string[]>()
  state.manifest?.cards.forEach((c) => {
    if (c.splitFrom) {
      const arr = map.get(c.splitFrom) ?? []
      arr.push(c.title)
      map.set(c.splitFrom, arr)
    }
  })
  return map
})

async function load(version: number, preferred?: ReadingPosition) {
  if (!theme) return
  state.loadError = null
  state.manifest = null
  state.savedRecord = null
  state.fromCache = false

  const saved = getSaved(props.themeId, version)
  if (saved) {
    // 已保存：直接用本地清单与配图，完全不依赖网络
    state.manifest = saved.manifest
    state.savedRecord = saved
    state.fromCache = true
    state.version = version
  } else if (netState.offline) {
    state.version = version
    state.loadError = `v${version} 从未保存到本机，离线状态下无法获取。缺的是该版本的正文清单与全部配图。`
    return
  } else {
    try {
      state.manifest = await fetchManifest(props.themeId, version)
      state.version = version
    } catch (err) {
      state.version = version
      state.loadError =
        err instanceof OfflineError
          ? '请求过程中网络断开，且本地没有保存过这个版本。'
          : '清单获取失败，请稍后重试。'
      return
    }
  }

  position.value = preferred ?? (await loadPosition(props.themeId))
  // 成功打开（无论来自本机还是在线）后钉住该版本：之后发布新版也不自动换页
  await savePinnedVersion(props.themeId, version)
  await nextTick()
  restoreScroll()
}

function restoreScroll() {
  const el = scrollEl.value
  if (!el) return
  const pos = position.value
  if (!pos) {
    el.scrollTop = 0
    restoreNote.value = ''
    return
  }
  const target = cardRefs.value[pos.cardId]
  if (target) {
    el.scrollTop = target.offsetTop - (el as HTMLElement).offsetTop + pos.offset
    restoreNote.value = `已恢复到「${pos.cardTitle}」附近的阅读位置`
  } else {
    el.scrollTop = 0
    restoreNote.value = '原来停留的卡片在新版本中不存在，已回到开头'
  }
}

let saveTimer: number | null = null
function onScroll() {
  const el = scrollEl.value
  if (!el || !state.manifest) return
  const containerTop = el.offsetTop
  const probe = el.scrollTop + containerTop + 24
  let current = state.manifest.cards[0]
  for (const card of state.manifest.cards) {
    const node = cardRefs.value[card.id]
    if (node && node.offsetTop <= probe) current = card
  }
  const node = cardRefs.value[current.id]
  const offset = node ? Math.max(0, el.scrollTop + containerTop - node.offsetTop) : 0
  const next: ReadingPosition = {
    cardId: current.id,
    cardTitle: current.title,
    offset,
    updatedAt: Date.now(),
  }
  position.value = next
  if (saveTimer) clearTimeout(saveTimer)
  saveTimer = window.setTimeout(() => void savePosition(props.themeId, next), 300)
}

async function acceptUpdate() {
  if (!updateTarget.value || !state.manifest) return
  switching.value = true
  const oldManifest = state.manifest
  const oldPosition = position.value
  updateNoticeDismissed.value = true

  const mapped = mapPosition(oldPosition, oldManifest, updateTarget.value)
  try {
    await load(updateTarget.value.version, mapped)
    if (state.manifest && mapped) restoreNote.value = `已切换到 v${updateTarget.value.version}：${restoreNote.value}`
  } finally {
    switching.value = false
  }
}

function dismissNotice() {
  updateNoticeDismissed.value = true
}

function setCardRef(el: Element | any, id: string) {
  cardRefs.value[id] = (el as HTMLElement) ?? null
}

onMounted(async () => {
  await refreshSaved()
  published.value = publishedVersionOf(props.themeId)
  // 重开页面时优先回到上次钉住的版本（模拟「手上这一页不被换掉」）；首次进入用发布版
  const pinned = await loadPinnedVersion(props.themeId)
  await load(pinned ?? published.value)
  heartbeat.start(props.themeId, state.version)
})

watch(
  () => state.version,
  (v) => {
    heartbeat.stop()
    heartbeat.start(props.themeId, v)
  },
)

onBeforeUnmount(() => {
  heartbeat.stop()
  if (saveTimer) clearTimeout(saveTimer)
})

if (!theme) {
  router.replace('/')
}
</script>

<template>
  <div v-if="theme" class="reader">
    <header class="card reader-head">
      <div>
        <h2 style="margin-bottom: 2px">{{ theme.machine }}</h2>
        <p class="muted" style="margin: 0">{{ theme.topic }}</p>
      </div>
      <div class="row">
        <div class="switch">
          <button
            v-for="v in theme.versions"
            :key="v.version"
            :class="{ active: state.version === v.version }"
            @click="load(v.version)"
          >
            v{{ v.version }}
          </button>
        </div>
        <span v-if="state.fromCache" class="badge ok">本机离线资料</span>
        <span v-else-if="state.manifest" class="badge info">在线阅读（配图会自动缓存）</span>
        <span :class="['badge', netState.offline ? 'bad' : 'gray']">{{ netState.offline ? '网络：断' : '网络：通' }}</span>
      </div>
    </header>

    <section v-if="state.manifest" class="card manifest-meta">
      <div class="row between">
        <div>
          <strong>v{{ state.manifest.version }}（{{ state.manifest.publishedAt }}）</strong>
          <span class="muted"> · {{ state.manifest.releaseNote }}</span>
        </div>
        <span v-if="state.savedRecord && !state.savedRecord.complete" class="badge warn">
          本机副本缺 {{ state.savedRecord.missing.length }} 个文件
        </span>
      </div>
      <ul v-if="state.savedRecord && !state.savedRecord.complete" class="missing-list">
        <li v-for="m in state.savedRecord.missing" :key="m.id" class="mono">{{ m.id }} — {{ m.reason }}</li>
      </ul>
    </section>

    <div v-if="hasUpdate && updateTarget" class="update-banner card">
      <div>
        <strong>🆕 服务器已发布 v{{ updateTarget.version }}，你正在看的仍是 v{{ state.version }}</strong>
        <p class="muted" style="margin: 4px 0 0">
          不会自动替换你手上这一页。同意切换后才会换版，并尽量从原来的位置继续；点「暂不切换」则留在当前版本。
        </p>
      </div>
      <div class="row">
        <button class="primary" :disabled="switching" @click="acceptUpdate">
          {{ switching ? '切换中…' : `同意切换到 v${updateTarget.version}` }}
        </button>
        <button @click="dismissNotice">暂不切换</button>
      </div>
    </div>

    <p v-if="restoreNote" class="restore-note">📍 {{ restoreNote }}</p>

    <div v-if="state.manifest" ref="scrollEl" class="scroll-area" @scroll="onScroll">
      <article
        v-for="card in state.manifest.cards"
        :key="card.id"
        :ref="(el) => setCardRef(el, card.id)"
        class="card guide-card"
      >
        <h3>
          {{ card.title }}
          <span v-if="card.splitFrom" class="badge warn split-tag" title="由旧版同名卡片拆分而来">新版拆分卡</span>
        </h3>
        <p v-for="(para, i) in card.paragraphs" :key="i">{{ para }}</p>
        <template v-for="imgId in card.imageIds" :key="imgId">
          <GuideImage v-if="assetMap.has(imgId)" :asset="assetMap.get(imgId)!" :offline-saved="state.fromCache" />
          <div v-else class="card broken-ref">清单引用了未知配图：<span class="mono">{{ imgId }}</span></div>
        </template>
        <p v-if="splitSources.has(card.id)" class="muted small">
          新版已把这张卡拆为：<strong v-for="t in splitSources.get(card.id)" :key="t">「{{ t }}」 </strong>
        </p>
      </article>
    </div>

    <div v-else-if="state.loadError" class="card error-card">
      <h3>📭 这份资料现在打不开</h3>
      <p>{{ state.loadError }}</p>
      <div class="row">
        <button class="primary" @click="router.push('/')">回资料列表</button>
        <button v-if="netState.offline" @click="router.push('/storage')">查看已保存内容</button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.reader {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.reader-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
}

.manifest-meta {
  font-size: 13.5px;
}

.row.between {
  justify-content: space-between;
}

.missing-list {
  margin: 8px 0 0;
  padding-left: 18px;
  color: var(--amber);
  font-size: 12.5px;
}

.update-banner {
  border-color: var(--brand);
  background: var(--brand-soft);
  display: flex;
  justify-content: space-between;
  gap: 14px;
  flex-wrap: wrap;
  align-items: center;
}

.restore-note {
  margin: 0;
  background: var(--green-soft);
  color: var(--green);
  border-radius: 10px;
  padding: 8px 14px;
  font-weight: 600;
  font-size: 13.5px;
}

.scroll-area {
  max-height: calc(100vh - 250px);
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 14px;
  padding-right: 6px;
}

.guide-card {
  scroll-margin-top: 12px;
}

.split-tag {
  font-size: 11px;
  vertical-align: middle;
  margin-left: 6px;
}

.small {
  font-size: 12.5px;
}

.broken-ref {
  border-style: dashed;
  border-color: var(--red);
  color: var(--red);
  padding: 10px 14px;
}

.error-card {
  text-align: left;
}
</style>
