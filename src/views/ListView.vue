<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { catalogStore } from '../stores/catalog'
import { totalPages } from '../core/catalog'
import { ScrollAnchorKeeper } from '../utils/scrollAnchor'
import PageSlot from '../components/PageSlot.vue'

const store = catalogStore
const state = store.state

const listRoot = ref<HTMLElement | null>(null)
const sentinel = ref<HTMLElement | null>(null)
const flashId = ref<string | null>(null)
const showBackTop = ref(false)

let keeper: ScrollAnchorKeeper | null = null
let observer: IntersectionObserver | null = null
let flashTimer: ReturnType<typeof setTimeout> | undefined
let correctTimer: ReturnType<typeof setTimeout> | undefined

const pageNumbers = computed(() =>
  Object.keys(state.slots)
    .map(Number)
    .filter((n) => Number.isInteger(n) && n > 0)
    .sort((a, b) => a - b),
)

const pageCount = computed(() => totalPages(state.total || 300, state.pageSize))

const allLoaded = computed(
  () =>
    state.total > 0 &&
    pageNumbers.value.length >= pageCount.value &&
    pageNumbers.value.every((p) => state.slots[p]?.status === 'ok'),
)

/** 把目标卡片滚动到期望的视口顶部位置；返回卡片是否已在 DOM 中 */
function scrollCardToDesiredTop(id: string, desiredTop: number): boolean {
  const root = listRoot.value
  if (!root) return false
  const el = root.querySelector<HTMLElement>(`[data-card-id="${id}"]`)
  if (!el) return false
  const currentTop = el.getBoundingClientRect().top
  window.scrollBy(0, currentTop - desiredTop)
  return true
}

function waitFrame(): Promise<void> {
  return new Promise((resolve) => requestAnimationFrame(() => resolve()))
}

/** 应用最近一次恢复计划：等待目标卡片渲染 → 定位 → 重新基线化滚动锚定 */
async function applyPlan(): Promise<void> {
  const plan = state.plan
  if (!plan) return

  flashId.value = plan.targetId
  if (flashTimer) clearTimeout(flashTimer)
  flashTimer = setTimeout(() => {
    flashId.value = null
  }, 2400)

  keeper?.setPaused(true)
  await nextTick()

  if (!plan.targetId) {
    window.scrollTo({ top: 0 })
  } else {
    // 数据刚回来时卡片可能还没 patch 完，最多等约 1.5s
    for (let i = 0; i < 90; i += 1) {
      if (scrollCardToDesiredTop(plan.targetId, plan.desiredTop)) break
      await waitFrame()
    }
    // 布局稳定后做二次校正（骨架/字体等引起的微小位移）
    await waitFrame()
    await waitFrame()
    scrollCardToDesiredTop(plan.targetId, plan.desiredTop)
    if (correctTimer) clearTimeout(correctTimer)
    const targetId = plan.targetId
    const desiredTop = plan.desiredTop
    correctTimer = setTimeout(() => {
      scrollCardToDesiredTop(targetId, desiredTop)
      keeper?.rebaseline()
    }, 260)
  }

  keeper?.rebaseline()
  keeper?.setPaused(false)
}

function onWindowScroll(): void {
  showBackTop.value = window.scrollY > 560
}

function backToTop(): void {
  window.scrollTo({ top: 0, behavior: 'smooth' })
}

/** 兜底链式加载：新页插入后若哨兵仍在预取范围内，继续拉下一页 */
async function maybeChainLoad(): Promise<void> {
  await nextTick()
  const el = sentinel.value
  if (!el) return
  const rect = el.getBoundingClientRect()
  if (rect.top < window.innerHeight + 720 && rect.bottom > 0) {
    await store.loadNextPage()
  }
}

onMounted(() => {
  if (listRoot.value) {
    keeper = new ScrollAnchorKeeper(listRoot.value, () => state.anchorScrollEnabled)
    keeper.start()
  }

  observer = new IntersectionObserver(
    (entries) => {
      if (entries.some((entry) => entry.isIntersecting)) {
        void store.loadNextPage()
      }
    },
    { rootMargin: '720px 0px 720px 0px' },
  )
  if (sentinel.value) observer.observe(sentinel.value)

  window.addEventListener('scroll', onWindowScroll, { passive: true })

  // 首次进入 / 从详情返回：计算恢复计划（planNonce 变化会触发 applyPlan）
  void store.enterList()
})

onBeforeUnmount(() => {
  keeper?.stop()
  keeper = null
  observer?.disconnect()
  observer = null
  window.removeEventListener('scroll', onWindowScroll)
  if (flashTimer) clearTimeout(flashTimer)
  if (correctTimer) clearTimeout(correctTimer)
})

// 排序 / 页大小 / 数据演练导致的新计划（组件仍挂载时）
watch(
  () => state.planNonce,
  () => {
    void applyPlan()
  },
)

// 页槽数量或状态变化后检查是否需要继续预取
watch(
  () => [pageNumbers.value.length, pageNumbers.value.map((p) => state.slots[p]?.status).join('|')].join('#'),
  () => {
    void maybeChainLoad()
  },
)
</script>

<template>
  <main class="page" data-testid="list-view">
    <div class="list-toolbar" role="toolbar" aria-label="图鉴列表工具条">
      <div class="seg" role="group" aria-label="排序方式">
        <button
          type="button"
          data-testid="sort-code"
          :aria-pressed="state.sort === 'code'"
          @click="store.setSort('code')"
        >
          按编号
        </button>
        <button
          type="button"
          data-testid="sort-name"
          :aria-pressed="state.sort === 'name'"
          @click="store.setSort('name')"
        >
          按名称
        </button>
      </div>

      <span class="toolbar-meta" data-testid="list-meta">
        共 {{ state.total || '—' }} 条 · 每页 {{ state.pageSize }} 条 · 已请求 {{ pageNumbers.length }} 页
      </span>

      <div class="toolbar-spacer">
        <label class="select-wrap">
          每页
          <select
            :value="state.pageSize"
            data-testid="page-size"
            @change="store.setPageSize(Number(($event.target as HTMLSelectElement).value))"
          >
            <option :value="8">8</option>
            <option :value="12">12</option>
            <option :value="20">20</option>
          </select>
          条
        </label>

        <label class="switch-label" title="关闭后，展开卡片或补页导致高度变化时页面会自然滚动，可对比锚定效果">
          <span class="switch">
            <input
              type="checkbox"
              data-testid="anchor-toggle"
              :checked="state.anchorScrollEnabled"
              @change="state.anchorScrollEnabled = ($event.target as HTMLInputElement).checked"
            />
            <span class="switch-track"></span>
          </span>
          滚动锚定
        </label>

        <button type="button" class="btn btn-small" data-testid="drill-btn" @click="store.drillConcurrent(4)">
          乱序并发 1–4 页
        </button>
      </div>
    </div>

    <div ref="listRoot" class="list-root" data-testid="list-root">
      <PageSlot
        v-for="p in pageNumbers"
        :key="p"
        :page="p"
        :slot="state.slots[p]"
        :flash-id="flashId"
      />

      <div ref="sentinel" class="sentinel" data-testid="sentinel" aria-hidden="true"></div>

      <div v-if="allLoaded" class="list-end" data-testid="list-end">
        —— 已加载全部 {{ state.total }} 条虚构标本（共 {{ pageCount }} 页）——
      </div>
    </div>

    <button
      v-if="showBackTop"
      type="button"
      class="back-to-top"
      data-testid="back-to-top"
      aria-label="回到顶部"
      @click="backToTop"
    >
      ↑
    </button>

    <div
      v-if="state.banner"
      class="banner-toast"
      :class="{ 'is-warn': state.plan?.kind === 'relocate-deleted' }"
      data-testid="relocate-banner"
      role="status"
    >
      <p>{{ state.banner }}</p>
      <button type="button" data-testid="banner-close" @click="store.dismissBanner()">知道了</button>
    </div>
  </main>
</template>
