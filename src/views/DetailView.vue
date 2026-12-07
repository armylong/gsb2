<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { catalogStore } from '../stores/catalog'
import { db, mockApi } from '../data/mockApi'
import type { Specimen } from '../core/catalog'

const props = defineProps<{ id: string }>()

const router = useRouter()
const store = catalogStore
const state = store.state

const item = ref<Specimen | null>(null)
const loading = ref(true)
const copied = ref(false)
/** 数据版本本地镜像：演练台增删后驱动邻居列表与删除态刷新 */
const version = ref(state.dataVersion)
let copyTimer: ReturnType<typeof setTimeout> | undefined

const absoluteLink = computed(() => {
  const href = router.resolve({ name: 'detail', params: { id: props.id } }).href
  return `${window.location.origin}${href}`
})

const orderedNeighbors = computed<Specimen[]>(() => {
  // 依赖 version，数据变更后重新排序
  void version.value
  return db.sorted(state.sort)
})

const currentIndex = computed(() => orderedNeighbors.value.findIndex((r) => r.id === props.id))
const prevItem = computed<Specimen | null>(() =>
  currentIndex.value > 0 ? orderedNeighbors.value[currentIndex.value - 1] : null,
)
const nextItem = computed<Specimen | null>(() =>
  currentIndex.value >= 0 && currentIndex.value < orderedNeighbors.value.length - 1
    ? orderedNeighbors.value[currentIndex.value + 1]
    : null,
)

const swatchStyle = computed(() =>
  item.value ? ({ '--hue': String(item.value.hue) } as Record<string, string>) : {},
)

async function loadDetail(): Promise<void> {
  loading.value = true
  copied.value = false
  const found = await mockApi.fetchById(props.id)
  item.value = found
  loading.value = false
  window.scrollTo({ top: 0 })
}

/** 网页上的「返回」：有 SPA 历史就后退（与浏览器后退走同一套列表恢复）；
 *  直接打开直链进入时没有历史，则回列表首页，列表仍会按锚点或首屏呈现 */
function goBack(): void {
  const historyState = window.history.state as { back?: string | null } | null
  if (historyState?.back) {
    router.back()
  } else {
    void router.push({ name: 'list' })
  }
}

async function copyLink(): Promise<void> {
  const text = absoluteLink.value
  try {
    await navigator.clipboard.writeText(text)
  } catch {
    const ta = document.createElement('textarea')
    ta.value = text
    ta.style.position = 'fixed'
    ta.style.opacity = '0'
    document.body.appendChild(ta)
    ta.select()
    document.execCommand('copy')
    document.body.removeChild(ta)
  }
  copied.value = true
  if (copyTimer) clearTimeout(copyTimer)
  copyTimer = setTimeout(() => (copied.value = false), 1800)
}

function simulateDelete(): void {
  store.deleteSpecimen(props.id, { setAnchor: true })
}

onMounted(loadDetail)
watch(() => props.id, loadDetail)

// 演练台在详情停留期间插入 / 删除 / 重置数据
watch(
  () => state.dataVersion,
  (v) => {
    version.value = v
    item.value = db.getById(props.id)
  },
)

onBeforeUnmount(() => {
  if (copyTimer) clearTimeout(copyTimer)
})
</script>

<template>
  <main class="page page-narrow" data-testid="detail-view">
    <div class="detail-back-row">
      <button type="button" class="btn btn-primary" data-testid="back-button" @click="goBack">
        ← 返回图鉴列表
      </button>
      <button type="button" class="btn" data-testid="detail-open-console" @click="store.toggleConsole(true)">
        打开演练台
      </button>
      <span class="toolbar-meta" data-testid="detail-id-line">记录 ID：{{ id }}</span>
    </div>

    <!-- 加载态 -->
    <section v-if="loading" class="detail-loading" data-testid="detail-loading">
      <div class="sk-block"></div>
      <p>正在从本地 Mock 读取标本详情…</p>
    </section>

    <!-- 记录已被演练台删除 -->
    <section v-else-if="!item" class="detail-deleted" data-testid="detail-deleted">
      <div class="deleted-icon" aria-hidden="true">
        <svg width="46" height="46" viewBox="0 0 24 24" fill="none" stroke="#b3261e" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
          <polyline points="3 6 5 6 21 6"></polyline>
          <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"></path>
          <path d="M10 11v6M14 11v6"></path>
          <path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"></path>
        </svg>
      </div>
      <h2>这条标本已从本地数据中删除</h2>
      <p>
        演练台的删除操作已经生效。返回列表时，会以原记录为锚点，自动定位到当前排序下最近的存活条目，
        并在底部提示邻居名称，你可以从那里继续浏览。
      </p>
      <button type="button" class="btn btn-primary" data-testid="deleted-back" @click="goBack">
        返回列表并定位邻近条目
      </button>
    </section>

    <!-- 详情主体 -->
    <article v-else class="detail-hero" :style="swatchStyle" :data-testid="`detail-${item.id}`">
      <div class="detail-hero-top">
        <div class="detail-swatch" aria-hidden="true">{{ item.name.charAt(0) }}</div>
        <div class="detail-title-block">
          <h1 data-testid="detail-name">{{ item.name }}</h1>
          <div class="detail-code-line">
            <span class="card-code" data-testid="detail-code">{{ item.code }}</span>
            <span class="detail-rarity">{{ item.rarity }}</span>
            <span class="toolbar-meta">排序：{{ state.sort === 'code' ? '按图鉴编号' : '按名称拼音' }}</span>
          </div>
          <div class="detail-quick-actions">
            <button type="button" class="btn btn-small" data-testid="copy-link" @click="copyLink">
              {{ copied ? '已复制 ✓' : '复制本地直链' }}
            </button>
            <a
              class="btn btn-small btn-primary"
              :href="absoluteLink"
              target="_blank"
              rel="noopener noreferrer"
              data-testid="open-link"
            >
              在新标签页打开直链 ↗
            </a>
            <button type="button" class="btn btn-small btn-danger" data-testid="detail-delete-btn" @click="simulateDelete">
              模拟删除本条（演练）
            </button>
          </div>
        </div>
      </div>

      <div class="detail-body">
        <dl class="detail-meta-grid">
          <div class="meta-item">
            <dt>分类</dt>
            <dd>{{ item.category }}</dd>
          </div>
          <div class="meta-item">
            <dt>年代 / 层位</dt>
            <dd>{{ item.era }}</dd>
          </div>
          <div class="meta-item">
            <dt>产地</dt>
            <dd>{{ item.origin }}</dd>
          </div>
          <div class="meta-item">
            <dt>记录 ID</dt>
            <dd><code>{{ item.id }}</code></dd>
          </div>
        </dl>

        <section class="detail-section">
          <h2>标本说明</h2>
          <p class="detail-description" data-testid="detail-description">{{ item.description }}</p>
        </section>

        <section class="detail-section">
          <h2>标签</h2>
          <div class="detail-tags">
            <span v-for="tag in item.tags" :key="tag" class="tag">{{ tag }}</span>
          </div>
        </section>

        <section class="detail-link-box">
          <label for="detail-url">可直接打开的本地链接（复制到新标签页 / 发给同事）</label>
          <div class="detail-link-row">
            <span class="detail-link-url" id="detail-url" data-testid="detail-url">{{ absoluteLink }}</span>
            <button type="button" class="btn" @click="copyLink">{{ copied ? '已复制' : '复制' }}</button>
          </div>
        </section>

        <nav class="detail-pager" aria-label="相邻标本">
          <RouterLink
            v-if="prevItem"
            class="pager-link prev"
            :to="{ name: 'detail', params: { id: prevItem.id } }"
            data-testid="pager-prev"
          >
            <span class="pager-dir">← 上一条（{{ state.sort === 'code' ? '编号序' : '名称序' }}）</span>
            <span class="pager-name">{{ prevItem.name }} · {{ prevItem.code }}</span>
          </RouterLink>
          <span v-else></span>
          <RouterLink
            v-if="nextItem"
            class="pager-link next"
            :to="{ name: 'detail', params: { id: nextItem.id } }"
            data-testid="pager-next"
          >
            <span class="pager-dir">下一条（{{ state.sort === 'code' ? '编号序' : '名称序' }}）→</span>
            <span class="pager-name">{{ nextItem.name }} · {{ nextItem.code }}</span>
          </RouterLink>
        </nav>
      </div>
    </article>
  </main>
</template>
