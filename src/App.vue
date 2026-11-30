<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import ResultsPanel from './components/ResultsPanel.vue'
import MergePanel from './components/MergePanel.vue'
import ListColumn from './components/ListColumn.vue'
import DiffPanel from './components/DiffPanel.vue'
import { CATEGORIES, type CategoryFilter, type Side } from './domain/types'
import { browserStorage, createDesk, nameLineage, type DeskStore } from './state/desk'
import { INCOMING_VERSIONS, OUTGOING_VERSIONS } from './data/fixtures'
import { formatTime, normalizeName } from './domain/record'

const STORAGE_KEY = 'handover-desk:v1'
const VERSIONS = { outgoing: OUTGOING_VERSIONS, incoming: INCOMING_VERSIONS }

const desk: DeskStore = createDesk({
  versions: VERSIONS,
  storage: browserStorage(STORAGE_KEY),
})
const state = desk.state
const commitMessage = ref<string | null>(null)
const restoredBanner = ref(state.restored)

// 依赖显式读取，保证计算函数随响应式状态更新
const validation = computed(() => {
  void state.selectedOutgoingId
  void state.selectedIncomingIds.length
  void state.confirmations.length
  return desk.validation()
})

const canCommit = computed(() => {
  void state.acknowledged.length
  void validation.value
  return desk.canCommit()
})

const outgoingSelection = computed(() => {
  void state.selectedOutgoingId
  return desk.outgoingSelection()
})

const incomingSelection = computed(() => {
  void state.selectedIncomingIds.length
  return desk.incomingSelection()
})

const outgoingRecords = computed(() => {
  void state.filter
  void state.outgoingVersionId
  return desk.visibleRecords('outgoing')
})

const incomingRecords = computed(() => {
  void state.filter
  void state.incomingVersionId
  return desk.visibleRecords('incoming')
})

const usedOutgoingIds = computed(() =>
  state.confirmations.map((confirmation) => confirmation.outgoing.record.id),
)

const usedIncomingIds = computed(() =>
  state.confirmations.flatMap((confirmation) =>
    confirmation.incoming.map((source) => source.record.id),
  ),
)

const mergedConfirmations = computed(() => {
  void state.confirmations.length
  return desk.mergedRows().map((row) => row.confirmation)
})

const pendingCount = computed(() => {
  void state.confirmations.length
  return desk.pendingRows().length
})
const expiredCount = computed(() => {
  void state.confirmations.length
  return desk.expiredConfirmations().length
})
const activeCount = computed(() => {
  void state.confirmations.length
  return desk.activeConfirmations().length
})

const outgoingVersion = computed(() => desk.currentOutgoingVersion())
const incomingVersion = computed(() => desk.currentIncomingVersion())

const traceRecord = computed(() => {
  if (!state.traceRecordId) return null
  return (
    desk.records('outgoing').find((record) => record.id === state.traceRecordId) ??
    desk.records('incoming').find((record) => record.id === state.traceRecordId) ??
    null
  )
})

/** 追溯高亮用记录 id：行号在两侧会重复，按行号会误标到别的物品。 */
const traceIds = computed(() => {
  const record = traceRecord.value
  if (!record) return []
  const target = normalizeName(record.name)
  const related = (name: string) => {
    const value = normalizeName(name)
    return value.length > 0 && (value === target || value.includes(target) || target.includes(value))
  }
  return [
    ...desk.records('outgoing').filter((row) => related(row.name)).map((row) => row.id),
    ...desk.records('incoming').filter((row) => related(row.name)).map((row) => row.id),
  ]
})

const traceGroupCount = computed(() => {
  if (!state.traceRecordId) return 0
  return state.confirmations.filter(
    (confirmation) =>
      confirmation.outgoing.record.id === state.traceRecordId ||
      confirmation.incoming.some((source) => source.record.id === state.traceRecordId),
  ).length
})

const selectedName = computed(() => {
  const record = outgoingSelection.value ?? incomingSelection.value[0] ?? null
  return record?.name ?? ''
})

const lineageRows = computed(() => {
  void state.outgoingVersionId
  void state.incomingVersionId
  void selectedName.value
  return nameLineage(VERSIONS, { outgoing: state.outgoingVersionId, incoming: state.incomingVersionId }, selectedName.value)
})

function selectOutgoing(recordId: string): void {
  desk.toggleOutgoing(recordId)
  commitMessage.value = null
}

function selectIncoming(recordId: string): void {
  desk.toggleIncoming(recordId)
  commitMessage.value = null
}

function focusSide(side: Side): void {
  desk.setActiveSide(side)
}

function onCommit(): void {
  commitMessage.value = desk.commit().message
}

function onUndo(): void {
  commitMessage.value = desk.undo() ? '已撤销上一步' : '没有可撤销的操作'
}

function onRedo(): void {
  commitMessage.value = desk.redo() ? '已重做上一步' : '没有可重做的操作'
}

function onLoadVersion(side: Side, event: Event): void {
  desk.loadVersion(side, (event.target as HTMLSelectElement).value)
  commitMessage.value = null
}

function setFilter(filter: CategoryFilter): void {
  desk.setFilter(filter)
}

function onCursor(side: Side, recordId: string): void {
  desk.setActiveSide(side)
  state.cursor[side] = recordId
}

function onSelectCursor(): void {
  const side = state.activeSide
  const cursor = state.cursor[side]
  if (!cursor) return
  if (side === 'outgoing') selectOutgoing(cursor)
  else selectIncoming(cursor)
}

function onTrace(recordId: string): void {
  desk.trace(recordId)
}

function resetTrace(): void {
  desk.trace(null)
}

function dismissRestored(): void {
  restoredBanner.value = false
  window.clearTimeout(bannerTimer)
}

/** 光标移动后把 DOM 焦点同步过去，这样随后的 Enter 才会作用在当前行。 */
function syncFocusToCursor(side: Side): void {
  const cursor = state.cursor[side]
  if (!cursor) return
  const target = document.querySelector<HTMLElement>(
    `[data-side="${side}"] [data-record-id="${cursor}"]`,
  )
  target?.focus()
}

function handleKeydown(event: KeyboardEvent): void {
  const target = event.target as HTMLElement | null
  // 输入框、下拉框内保留原生按键行为
  if (target && ['INPUT', 'SELECT', 'TEXTAREA'].includes(target.tagName)) return
  const activeSide = state.activeSide
  const other: Side = activeSide === 'outgoing' ? 'incoming' : 'outgoing'
  switch (event.key) {
    case 'ArrowDown':
      event.preventDefault()
      desk.moveCursor(activeSide, 1)
      syncFocusToCursor(activeSide)
      break
    case 'ArrowUp':
      event.preventDefault()
      desk.moveCursor(activeSide, -1)
      syncFocusToCursor(activeSide)
      break
    case 'ArrowRight':
    case 'ArrowLeft':
      event.preventDefault()
      desk.setActiveSide(other)
      syncFocusToCursor(other)
      break
    case 'Enter':
    case ' ':
      if (target && target.tagName === 'BUTTON') return
      event.preventDefault()
      onSelectCursor()
      break
    case 'Home': {
      event.preventDefault()
      state.cursor[activeSide] = desk.visibleRecords(activeSide)[0]?.id ?? null
      syncFocusToCursor(activeSide)
      break
    }
    case 'End': {
      event.preventDefault()
      const rows = desk.visibleRecords(activeSide)
      state.cursor[activeSide] = rows[rows.length - 1]?.id ?? null
      syncFocusToCursor(activeSide)
      break
    }
    case 'z':
    case 'Z':
      if (event.metaKey || event.ctrlKey) {
        event.preventDefault()
        if (event.shiftKey) onRedo()
        else onUndo()
      }
      break
  }
}

let bannerTimer: number | undefined

function scheduleBannerDismiss(): void {
  window.clearTimeout(bannerTimer)
  bannerTimer = window.setTimeout(() => {
    restoredBanner.value = false
  }, 8000)
}

onMounted(() => {
  window.addEventListener('keydown', handleKeydown)
  if (restoredBanner.value) scheduleBannerDismiss()
})
onBeforeUnmount(() => {
  window.removeEventListener('keydown', handleKeydown)
  window.clearTimeout(bannerTimer)
})
</script>

<template>
  <div class="app">
    <header class="app-head">
      <div class="title-block">
        <p class="eyebrow">本地办公大厅 · 轮班交接</p>
        <h1>交接材料核对台</h1>
        <p class="subtitle">
          比较两份交接清单，挑出该合并的条目；同名不同批次与部分匹配都由你逐项确认。
        </p>
      </div>
      <div class="head-actions">
        <div class="history-actions">
          <button type="button" class="ghost" data-test="undo" :disabled="!desk.canUndo()" @click="onUndo">
            撤销
          </button>
          <button type="button" class="ghost" data-test="redo" :disabled="!desk.canRedo()" @click="onRedo">
            重做
          </button>
          <span class="history-count" data-test="history-count">
            可撤销 {{ state.past.length }} / 可重做 {{ state.future.length }}
          </span>
        </div>
        <button type="button" class="ghost danger" data-test="reset" @click="desk.resetAll()">
          清空从头开始
        </button>
      </div>
    </header>

    <div v-if="state.notice" class="notice-banner" role="status" data-test="notice-banner">
      <span>{{ state.notice }}</span>
      <button type="button" class="link-button" data-test="dismiss-notice" @click="desk.dismissNotice()">
        知道了
      </button>
    </div>

    <div v-if="restoredBanner" class="restore-banner" role="status" data-test="restore-banner">
      已恢复上次处理中的状态（确认组、撤销栈与选择）。
      <button type="button" class="link-button" @click="dismissRestored">知道了</button>
    </div>

    <div class="version-bar">
      <div class="version-select">
        <span class="side-badge outgoing">交出方</span>
        <label for="outgoing-version">清单版本</label>
        <select
          id="outgoing-version"
          data-test="outgoing-version"
          :value="state.outgoingVersionId"
          @change="onLoadVersion('outgoing', $event)"
        >
          <option v-for="version in OUTGOING_VERSIONS" :key="version.id" :value="version.id">
            {{ version.label }}
          </option>
        </select>
        <span class="version-meta">
          {{ outgoingVersion.operator }} · {{ formatTime(outgoingVersion.revisedAt) }}
        </span>
      </div>
      <div class="version-select">
        <span class="side-badge incoming">接收方</span>
        <label for="incoming-version">清单版本</label>
        <select
          id="incoming-version"
          data-test="incoming-version"
          :value="state.incomingVersionId"
          @change="onLoadVersion('incoming', $event)"
        >
          <option v-for="version in INCOMING_VERSIONS" :key="version.id" :value="version.id">
            {{ version.label }}
          </option>
        </select>
        <span class="version-meta">
          {{ incomingVersion.operator }} · {{ formatTime(incomingVersion.revisedAt) }}
        </span>
      </div>
      <p class="version-summary">
        {{ outgoingVersion.summary }}；{{ incomingVersion.summary }}
      </p>
    </div>

    <nav class="filter-bar" aria-label="按类别筛选">
      <span class="filter-label">类别</span>
      <button
        type="button"
        class="filter-chip"
        :class="{ on: state.filter === 'all' }"
        data-filter="all"
        :aria-pressed="state.filter === 'all'"
        @click="setFilter('all')"
      >
        全部
      </button>
      <button
        v-for="category in CATEGORIES"
        :key="category.id"
        type="button"
        class="filter-chip"
        :class="{ on: state.filter === category.id }"
        :data-filter="category.id"
        :aria-pressed="state.filter === category.id"
        @click="setFilter(category.id)"
      >
        {{ category.label }}
      </button>
    </nav>

    <main class="workspace">
      <div class="compare-area">
        <div class="columns">
          <ListColumn
            side="outgoing"
            :version-label="outgoingVersion.label"
            :version-meta="outgoingVersion.operator + ' · ' + outgoingVersion.summary"
            :records="outgoingRecords"
            :all-count="outgoingVersion.records.length"
            :cursor-id="state.cursor.outgoing"
            :selected-outgoing-id="state.selectedOutgoingId"
            :selected-incoming-ids="state.selectedIncomingIds"
            :used-ids="usedOutgoingIds"
            :active="state.activeSide === 'outgoing'"
            :trace-ids="traceIds"
            @select="selectOutgoing"
            @focus="focusSide"
            @cursor="(id: string) => onCursor('outgoing', id)"
          />
          <ListColumn
            side="incoming"
            :version-label="incomingVersion.label"
            :version-meta="incomingVersion.operator + ' · ' + incomingVersion.summary"
            :records="incomingRecords"
            :all-count="incomingVersion.records.length"
            :cursor-id="state.cursor.incoming"
            :selected-outgoing-id="state.selectedOutgoingId"
            :selected-incoming-ids="state.selectedIncomingIds"
            :used-ids="usedIncomingIds"
            :active="state.activeSide === 'incoming'"
            :trace-ids="traceIds"
            @select="selectIncoming"
            @focus="focusSide"
            @cursor="(id: string) => onCursor('incoming', id)"
          />
        </div>

        <section class="detail-area" aria-label="选中记录详情">
          <div class="selection-summary">
            <h2>选中对照</h2>
            <p v-if="outgoingSelection" class="sel-out">
              交出 {{ outgoingSelection.code }}「{{ outgoingSelection.name }}」 · 批次
              {{ outgoingSelection.batch }} · {{ outgoingSelection.qty }} {{ outgoingSelection.unit }}
            </p>
            <p v-else class="sel-out muted">未选交出方记录</p>
            <p class="sel-in">
              <template v-if="incomingSelection.length">
                接收
                {{ incomingSelection.map((r) => r.code + '「' + r.name + '」').join('、') }}
              </template>
              <span v-else class="muted">未选接收方记录</span>
            </p>
          </div>

          <DiffPanel :outgoing="outgoingSelection" :incoming="incomingSelection" />

          <div v-if="lineageRows.length > 1" class="same-name" data-test="lineage">
            <h3>同名条目 · 来龙去脉</h3>
            <p class="muted">
              下面按修订时间列出「{{ selectedName }}」在全部版本中的记录；当前版本行以高亮标出。
              批次不同或数量变动会直接写在行内。
            </p>
            <ul class="lineage-list">
              <li
                v-for="row in lineageRows"
                :key="row.side + row.versionId + row.record.id"
                :class="{ current: row.isCurrent, vanished: row.deletedInVersion }"
              >
                <span class="side-badge" :class="row.side">
                  {{ row.side === 'outgoing' ? '交出' : '接收' }}
                </span>
                <span class="version-tag">{{ row.versionLabel }}</span>
                <span class="mono">{{ row.record.code }}</span>
                <span v-if="row.deletedInVersion" class="danger-tag">本版已撤下</span>
                <template v-else>
                  <span class="batch-tag">批次 {{ row.record.batch }}</span>
                  <span class="qty-tag">{{ row.record.qty }} {{ row.record.unit }}</span>
                  <span v-if="row.changes.qty" class="change-chip">
                    数量 {{ row.changes.qty.from }} → {{ row.changes.qty.to }}
                  </span>
                  <span v-if="row.changes.code" class="change-chip">
                    行号 {{ row.changes.code.from }} → {{ row.changes.code.to }}
                  </span>
                  <span v-if="row.changes.batch" class="change-chip">
                    批次 {{ row.changes.batch.from }} → {{ row.changes.batch.to }}
                  </span>
                  <span v-if="row.changes.note" class="change-chip" :title="'原备注：' + row.changes.note.from">
                    备注已改
                  </span>
                  <span class="muted">{{ row.record.note }}</span>
                </template>
              </li>
            </ul>
          </div>

          <div v-if="traceRecord" class="trace-box" data-test="trace-box">
            <h3>追溯：{{ traceRecord.code }}「{{ traceRecord.name }}」</h3>
            <p class="muted">出现在 {{ traceGroupCount }} 个确认组中，相关同名行已在两侧清单高亮。</p>
            <button type="button" class="link-button" @click="resetTrace">结束追溯</button>
          </div>
        </section>
      </div>

      <div class="right-rail">
        <MergePanel
          :validation="validation"
          :acknowledged="state.acknowledged"
          :incoming-records="incomingVersion.records"
          :can-commit="canCommit"
          :commit-message="commitMessage"
          @acknowledge="(key: string) => desk.acknowledge(key)"
          @unacknowledge="(key: string) => desk.unacknowledge(key)"
          @acknowledge-all="desk.acknowledgeAll()"
          @commit="onCommit"
          @clear="desk.clearSelection()"
        />
      </div>
    </main>

    <section class="results-strip">
      <div class="results-stats">
        <span class="stat"><strong>{{ activeCount }}</strong> 有效组</span>
        <span class="stat"><strong>{{ expiredCount }}</strong> 过期待重审</span>
        <span class="stat"><strong>{{ pendingCount }}</strong> 待处理差额</span>
      </div>
      <ResultsPanel
        :confirmations="mergedConfirmations"
        :trace-record-id="state.traceRecordId"
        :trace-ids="traceIds"
        @remove="(id: string) => desk.removeConfirmation(id)"
        @review="(id: string) => desk.reviewConfirmation(id)"
        @trace="onTrace"
      />
    </section>

    <footer class="app-foot">
      <span>键盘：↑↓ 在当前列移动，←→ 切列，Enter / 空格 选中；⌘Z 撤销，⇧⌘Z 重做。</span>
      <span>状态自动保存在本机浏览器，刷新后带回来。</span>
    </footer>
  </div>
</template>
