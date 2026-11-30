<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { allSaved, previewCleanup, removeSaved, storageEstimate } from '../offline/store'
import { getTheme } from '../data'
import { isVersionBeingRead } from '../offline/presence'
import { formatBytes } from '../offline/reading'
import ConfirmModal from '../components/ConfirmModal.vue'
import type { CleanupPreview } from '../types'

const tick = ref(0)
const estimate = ref<{ usage: number; quota: number } | null>(null)
const pendingDelete = ref<CleanupPreview | null>(null)
const forceDelete = ref(false)
const lastResult = ref<string | null>(null)

onMounted(async () => {
  estimate.value = await storageEstimate()
  window.setInterval(() => {
    tick.value++
  }, 1500)
})

const groups = computed(() => {
  void tick.value
  return allSaved()
    .map((r) => {
      const theme = getTheme(r.themeId)
      const preview = previewCleanup(r.themeId, r.version)
      const beingRead = isVersionBeingRead(r.themeId, r.version)
      const bytes = Object.values(r.assets).reduce((s, a) => s + a.size, 0)
      return { record: r, theme, preview, beingRead, bytes }
    })
    .sort((a, b) => a.record.themeId.localeCompare(b.record.themeId) || a.record.version - b.record.version)
})

const totalBytes = computed(() =>
  groups.value.reduce((sum, g) => sum + g.bytes, 0),
)

function askDelete(preview: CleanupPreview) {
  pendingDelete.value = preview
  forceDelete.value = false
  lastResult.value = null
}

function onModalConfirm() {
  if (!pendingDelete.value) return
  if (isVersionBeingRead(pendingDelete.value.themeId, pendingDelete.value.version) && !forceDelete.value) return
  void confirmDelete()
}

async function confirmDelete() {
  if (!pendingDelete.value) return
  const p = pendingDelete.value
  const result = await removeSaved(p.themeId, p.version)
  pendingDelete.value = null
  forceDelete.value = false
  estimate.value = await storageEstimate()
  if (result) {
    lastResult.value = `已清理 ${p.themeId} v${p.version}：删除 ${result.toDelete.length} 个文件，释放 ${formatBytes(result.bytesFreed)}；${result.retained.length} 张共用图因其他资料仍在引用而保留。`
  }
}

function groupName(themeId: string) {
  return getTheme(themeId)?.machine ?? themeId
}
</script>

<template>
  <section class="stack">
    <div class="card">
      <h2 style="margin-bottom: 6px">本地存储管理</h2>
      <p class="muted" style="margin: 0">
        清理以「主题 × 版本」为一组。删除前可以看到每张配图的去向：只被本组使用的会真正删除，两个主题共用的配图在另一组还在时自动保留。
      </p>
      <p v-if="estimate" class="muted small" style="margin-top: 8px">
        浏览器报告本站占用约 {{ formatBytes(estimate.usage) }} / 配额 {{ formatBytes(estimate.quota) }}
        （统计含 IndexedDB 元数据，与下方正文配图体积之和会略有出入）。本组配图合计：{{ formatBytes(totalBytes) }}
      </p>
      <p v-if="lastResult" class="result-note">✅ {{ lastResult }}</p>
    </div>

    <div v-if="!groups.length" class="card empty">
      本机还没有保存任何离线资料，回 <RouterLink to="/">资料列表</RouterLink> 先保存一份。
    </div>

    <article v-for="g in groups" :key="g.record.themeId + g.record.version" class="card group-card">
      <header class="row between">
        <div>
          <h3 style="margin: 0">
            {{ groupName(g.record.themeId) }} · v{{ g.record.version }}
          </h3>
          <p class="muted small" style="margin: 4px 0 0">
            保存于 {{ new Date(g.record.savedAt).toLocaleString() }} · 配图 {{ Object.keys(g.record.assets).length }} 张 ·
            共 {{ formatBytes(g.bytes) }}
          </p>
        </div>
        <div class="row">
          <span v-if="g.record.complete" class="badge ok">完整</span>
          <span v-else class="badge warn">不完整（缺 {{ g.record.missing.length }}）</span>
          <span v-if="g.beingRead" class="badge bad">● 正在阅读</span>
          <button class="danger" @click="g.preview && askDelete(g.preview)">清理这一组</button>
        </div>
      </header>

      <div v-if="g.beingRead" class="reading-warning">
        ⚠️ 这个版本正打开在阅读页。清理会让当前页面的正文与配图失效，请先关闭阅读页，或在下方弹窗中明确确认强制清理。
      </div>

      <details class="preview-details">
        <summary>
          清理预览：将释放 {{ formatBytes(g.preview?.bytesFreed ?? 0) }}，删除 {{ g.preview?.toDelete.length ?? 0 }}
          个文件，保留 {{ g.preview?.retained.length ?? 0 }} 张共用图
        </summary>
        <div v-if="g.preview" class="preview-grid">
          <div>
            <h4 class="del-title">会删除（仅本组使用）</h4>
            <ul class="file-list">
              <li v-for="f in g.preview.toDelete" :key="f.id">
                <span class="mono">{{ f.id }}</span>
                <span class="muted">{{ formatBytes(f.size) }}</span>
              </li>
              <li v-if="!g.preview.toDelete.length" class="muted">无</li>
            </ul>
          </div>
          <div>
            <h4 class="keep-title">会保留（其他资料仍在引用）</h4>
            <ul class="file-list">
              <li v-for="f in g.preview.retained" :key="f.id">
                <span class="mono">{{ f.id }}</span>
                <span class="muted">
                  {{ formatBytes(f.size) }} · 引用于
                  <em v-for="u in f.usedBy" :key="u">{{ groupName(u.split(' v')[0]) }} {{ u.split(' ')[1] }} </em>
                </span>
              </li>
              <li v-if="!g.preview.retained.length" class="muted">无</li>
            </ul>
          </div>
        </div>
        <p v-if="!g.record.complete" class="muted small">
          这组本身是不完整副本，失败文件从未下载，不会出现在删除列表中。
        </p>
      </details>
    </article>

    <ConfirmModal
      :open="!!pendingDelete"
      :danger="true"
      title="确认清理这一组离线资料？"
      :confirm-text="isVersionBeingRead(pendingDelete?.themeId ?? '', pendingDelete?.version ?? -1) && !forceDelete ? '请先勾选强制清理' : '确认清理'"
      @cancel="pendingDelete = null"
      @confirm="onModalConfirm"
    >
      <template v-if="pendingDelete">
        <p>
          将删除 <strong>{{ pendingDelete.toDelete.length }}</strong> 个文件，释放
          <strong>{{ formatBytes(pendingDelete.bytesFreed) }}</strong
          >；{{ pendingDelete.retained.length }} 张共用配图会保留。
        </p>
        <ul class="modal-list">
          <li v-for="f in pendingDelete.toDelete" :key="f.id" class="mono">{{ f.id }}（{{ formatBytes(f.size) }}）</li>
        </ul>
        <label v-if="isVersionBeingRead(pendingDelete.themeId, pendingDelete.version)" class="force-check">
          <input type="checkbox" v-model="forceDelete" />
          我知道这个版本正在阅读页打开，仍要强制清理（当前页面内容将失效）
        </label>
      </template>
    </ConfirmModal>
  </section>
</template>

<style scoped>
.small {
  font-size: 12.5px;
}

.row.between {
  justify-content: space-between;
}

.empty {
  color: var(--muted);
}

.group-card {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.reading-warning {
  background: var(--red-soft);
  color: var(--red);
  border-radius: 10px;
  padding: 10px 14px;
  font-size: 13.5px;
  font-weight: 600;
}

.preview-details summary {
  font-size: 13.5px;
}

.preview-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 18px;
  margin-top: 10px;
}

@media (max-width: 720px) {
  .preview-grid {
    grid-template-columns: 1fr;
  }
}

h4 {
  margin-bottom: 6px;
}

.del-title {
  color: var(--red);
}

.keep-title {
  color: var(--green);
}

.file-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 12.5px;
}

.file-list li {
  display: flex;
  justify-content: space-between;
  gap: 8px;
  background: var(--gray-soft);
  border-radius: 6px;
  padding: 4px 8px;
}

.result-note {
  background: var(--green-soft);
  color: var(--green);
  border-radius: 10px;
  padding: 8px 14px;
  font-weight: 600;
  font-size: 13.5px;
  margin-bottom: 0;
}

.modal-list {
  max-height: 160px;
  overflow: auto;
  padding-left: 18px;
  font-size: 12.5px;
}

.force-check {
  display: flex;
  gap: 8px;
  align-items: flex-start;
  color: var(--red);
  font-weight: 600;
  font-size: 13.5px;
  margin-top: 10px;
}
</style>
