<script setup lang="ts">
import { computed, ref } from 'vue'
import ClothBoard from './components/ClothBoard.vue'
import StitchTable from './components/StitchTable.vue'
import HolePanel from './components/HolePanel.vue'
import PlaybackBar from './components/PlaybackBar.vue'
import { useStore } from './store/useStore'
import { exportStandaloneHtml, downloadTextFile } from './domain/exportHtml'
import { projectFromJSON, projectToJSON } from './domain/storage'
import type { BoardMode } from './domain/types'

const store = useStore()
const { project } = store

const fileInput = ref<HTMLInputElement | null>(null)
const importError = ref('')

const activePB = computed(() =>
  store.activeThreadId.value ? store.playbackOf(store.activeThreadId.value) : null,
)

const passLabel = computed(() =>
  store.activeThreadId.value ? store.currentPassLabel(store.activeThreadId.value) : null,
)

const threadConflicts = computed(() =>
  store.conflicts.value.filter((c) => c.threadId === store.activeThreadId.value),
)

const modeHint = computed(() => {
  const hints: Record<BoardMode, string> = {
    select: '查看模式:点孔查看穿过记录,点针脚可定位',
    append: '追加模式:在布板上点一个孔,就按正反面交替追加一针',
    insert: `插针模式:点一个孔,在第 ${store.insertAt.value + 1} 针之前插入(衔接问题会自动标红)`,
    knot: '扎结模式:点一个孔,在右侧面板选择要连接的线',
  }
  return hints[store.boardMode.value]
})

function onHoleClick(holeId: number): void {
  const mode = store.boardMode.value
  const threadId = store.activeThreadId.value
  if (mode === 'append' && threadId) {
    store.addStitch(threadId, holeId)
    return
  }
  if (mode === 'insert' && threadId) {
    store.addStitch(threadId, holeId, store.insertAt.value < 0 ? undefined : store.insertAt.value)
    store.setBoardMode('select')
    return
  }
  if (mode === 'knot') {
    store.selectHole(holeId)
    return
  }
  store.selectHole(store.selectedHoleId.value === holeId ? null : holeId)
}

function startInsert(index: number): void {
  store.setInsertAt(index)
}

function focusThread(threadId: string, stitchId: string): void {
  // 要求 5:只有用户显式跳转才换线;在别的线上做编辑不会改这里
  store.selectThread(threadId)
  const thread = project.threads.find((t) => t.id === threadId)
  const idx = thread?.stitches.findIndex((s) => s.id === stitchId) ?? -1
  if (idx >= 0) store.playbackOf(threadId).index = idx
}

function onFixInsert(payload: { boundaryIndex: number; holeId: number }): void {
  if (!store.activeThreadId.value) return
  store.fixConflictByInsert(store.activeThreadId.value, payload.boundaryIndex, payload.holeId)
}

function locateStitch(stitchId: string): void {
  if (!store.activeThread.value) return
  const idx = store.activeThread.value.stitches.findIndex((s) => s.id === stitchId)
  if (idx >= 0) {
    store.playbackOf(store.activeThreadId.value).index = idx
    const stitch = store.activeThread.value.stitches[idx]
    store.selectHole(stitch.holeId)
  }
}

function onExportHtml(): void {
  const html = exportStandaloneHtml(project)
  downloadTextFile('双面路线图.html', html, 'text/html')
}

function onExportJson(): void {
  downloadTextFile('布样数据.json', projectToJSON(project), 'application/json')
}

function onImportClick(): void {
  importError.value = ''
  fileInput.value?.click()
}

function onFileChange(event: Event): void {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  if (!file) return
  const reader = new FileReader()
  reader.onload = () => {
    try {
      const loaded = projectFromJSON(String(reader.result))
      store.stopPlayback()
      Object.assign(project, loaded)
      project.threads = loaded.threads
      project.knots = loaded.knots
      project.title = loaded.title
      project.cols = loaded.cols
      project.rows = loaded.rows
      store.selectHole(null)
      store.setBoardMode('select')
      store.activeThreadId.value = project.threads[0]?.id ?? ''
    } catch (err) {
      importError.value = err instanceof Error ? err.message : '文件无法识别'
    }
  }
  reader.readAsText(file)
  input.value = ''
}
</script>

<template>
  <div class="app">
    <header class="topbar">
      <div>
        <h1>绣线翻面练习</h1>
        <p class="subtitle">看一根线怎样从布的正面走到反面 · 手工教室</p>
      </div>
      <div class="top-actions">
        <button class="btn" @click="store.loadPreset('running')">载入练习一</button>
        <button class="btn" @click="store.loadPreset('two')">载入练习二</button>
        <button class="btn" @click="onExportHtml">导出双面路线图</button>
        <button class="btn ghost" @click="onExportJson">导出数据</button>
        <button class="btn ghost" @click="onImportClick">导入数据</button>
        <input
          ref="fileInput"
          type="file"
          accept="application/json,.json"
          hidden
          @change="onFileChange"
        />
      </div>
    </header>

    <p v-if="importError" class="import-error">导入失败:{{ importError }}</p>

    <div class="workspace">
      <!-- 左栏:线列表 + 针序表 -->
      <aside class="sidebar">
        <section class="card">
          <div class="card-head">
            <h2>走线({{ project.threads.length }} 根)</h2>
            <button class="btn small" @click="store.addThread()">加一根线</button>
          </div>
          <ul class="thread-list">
            <li
              v-for="t in project.threads"
              :key="t.id"
              :class="{ active: t.id === store.activeThreadId.value }"
            >
              <button class="thread-pick" @click="store.selectThread(t.id)">
                <span class="dot" :style="{ background: t.color }" />
                <input
                  class="thread-name"
                  :value="t.name"
                  @input="store.renameThread(t.id, ($event.target as HTMLInputElement).value)"
                />
                <span class="stitch-count">{{ t.stitches.length }} 针</span>
              </button>
              <button
                class="mini danger"
                title="删除整根线"
                @click="store.removeThread(t.id)"
              >
                删
              </button>
            </li>
          </ul>
        </section>

        <section class="card" v-if="store.activeThread.value">
          <div class="card-head">
            <h2>{{ store.activeThread.value.name }} · 针序表</h2>
          </div>
          <div class="mode-tools">
            <button
              class="btn small"
              :class="{ pressed: store.boardMode.value === 'append' }"
              @click="store.setBoardMode(store.boardMode.value === 'append' ? 'select' : 'append')"
            >
              在布板上追加针脚
            </button>
            <label class="check">
              <input type="checkbox" v-model="store.showOrder.value" />
              显示针序号
            </label>
          </div>
          <p class="mode-hint">{{ modeHint }}</p>
          <StitchTable
            :thread="store.activeThread.value"
            :conflicts="threadConflicts"
            :play-index="activePB?.index ?? -1"
            :total-holes="project.cols * project.rows"
            @toggle-dir="store.toggleStitchDir(store.activeThreadId.value, $event)"
            @remove="store.removeStitch(store.activeThreadId.value, $event)"
            @insert-before="startInsert"
            @fix-insert="onFixInsert"
            @locate="locateStitch"
          />
          <p v-if="threadConflicts.length" class="conflict-summary">
            本线有 {{ threadConflicts.length }} 处正反面衔接不上,已在布板和表格里标红,请自行接回去。
          </p>
        </section>
      </aside>

      <!-- 中栏:布板 -->
      <main class="main">
        <div class="view-switch">
          <button
            v-for="opt in (['both', 'front', 'back'] as const)"
            :key="opt"
            class="btn small"
            :class="{ pressed: store.viewMode.value === opt }"
            @click="store.setViewMode(opt)"
          >
            {{ opt === 'both' ? '正反并排' : opt === 'front' ? '只看正面' : '翻到反面' }}
          </button>
          <button
            class="btn small"
            :class="{ pressed: store.boardMode.value === 'knot' }"
            @click="store.setBoardMode(store.boardMode.value === 'knot' ? 'select' : 'knot')"
          >
            扎结模式
          </button>
          <button
            v-if="store.boardMode.value !== 'select'"
            class="btn small ghost"
            @click="store.setBoardMode('select')"
          >
            退出当前模式
          </button>
        </div>

        <div class="boards" :class="`mode-${store.viewMode.value}`">
          <ClothBoard
            v-if="store.viewMode.value !== 'back'"
            :project="project"
            side="front"
            :active-thread-id="store.activeThreadId.value"
            :play-index="activePB?.index ?? -1"
            :selected-hole-id="store.selectedHoleId.value"
            :conflicts="store.conflicts.value"
            :show-order="store.showOrder.value"
            @hole-click="onHoleClick"
          />
          <ClothBoard
            v-if="store.viewMode.value !== 'front'"
            :project="project"
            side="back"
            :active-thread-id="store.activeThreadId.value"
            :play-index="activePB?.index ?? -1"
            :selected-hole-id="store.selectedHoleId.value"
            :conflicts="store.conflicts.value"
            :show-order="store.showOrder.value"
            @hole-click="onHoleClick"
          />
        </div>

        <PlaybackBar
          :thread="store.activeThread.value"
          :play-index="activePB?.index ?? -1"
          :playing="activePB?.playing ?? false"
          :auto-flip="store.autoFlip.value"
          :current-from="passLabel?.from ?? null"
          :current-to="passLabel?.to ?? null"
          :current-hole-id="passLabel?.holeId ?? null"
          @step="(d) => store.playStep(store.activeThreadId.value, d)"
          @reset="store.resetPlayback()"
          @toggle-play="store.togglePlaying(store.activeThreadId.value)"
          @toggle-auto-flip="(v) => (store.autoFlip.value = v)"
        />

        <div class="legend">
          <span><i class="line solid" /> 正面走线(实线)</span>
          <span><i class="line dashed" /> 反面走线(虚线)</span>
          <span><i class="mark filled" /> 线头到达此面(实心)</span>
          <span><i class="mark open" /> 线头离开此面(空心)</span>
          <span><i class="mark knot" /> 同孔扎结</span>
          <span class="warn">线条画面相交 ≠ 打结</span>
        </div>
      </main>

      <!-- 右栏:孔详情 -->
      <aside class="side-panel">
        <HolePanel
          v-if="store.selectedHoleId.value !== null"
          :project="project"
          :hole-id="store.selectedHoleId.value"
          @close="store.selectHole(null)"
          @focus-thread="focusThread"
          @add-knot="store.addKnot"
          @remove-knot="store.removeKnot"
        />
        <section v-else class="card placeholder">
          <h2>孔位详情</h2>
          <p>点任意一个编号孔,可以看到它在整段走线里被穿过几次、每次从哪一面到哪一面。</p>
          <p>正反两块布板上点同一个孔,看到的是同一份穿过记录。</p>
        </section>
      </aside>
    </div>
  </div>
</template>

<style scoped>
.app {
  max-width: 1500px;
  margin: 0 auto;
  padding: 18px 22px 40px;
}
.topbar {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 16px;
  flex-wrap: wrap;
  margin-bottom: 14px;
}
h1 {
  margin: 0;
  font-size: 22px;
}
.subtitle {
  margin: 4px 0 0;
  color: #7a8794;
  font-size: 13px;
}
.top-actions {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}
.import-error {
  color: #b3261e;
  background: #fdecec;
  border-radius: 8px;
  padding: 8px 12px;
  font-size: 13px;
}
.workspace {
  display: grid;
  grid-template-columns: 360px minmax(0, 1fr) 320px;
  gap: 16px;
  align-items: start;
}
.sidebar,
.side-panel {
  display: flex;
  flex-direction: column;
  gap: 14px;
  position: sticky;
  top: 14px;
  max-height: calc(100vh - 28px);
  overflow: auto;
}
.card {
  background: #fff;
  border: 1px solid #d8dee3;
  border-radius: 14px;
  padding: 14px;
}
.card-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 10px;
}
.card h2 {
  margin: 0;
  font-size: 14.5px;
}
.thread-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.thread-list li {
  display: flex;
  align-items: center;
  gap: 6px;
  border-radius: 10px;
  border: 1px solid transparent;
  padding: 4px 6px;
}
.thread-list li.active {
  background: #eef5fb;
  border-color: #b9d4ec;
}
.thread-pick {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: 1;
  background: none;
  border: none;
  cursor: pointer;
  padding: 2px 0;
  min-width: 0;
}
.thread-name {
  border: none;
  background: transparent;
  font-size: 13px;
  flex: 1;
  min-width: 0;
  color: #23303a;
}
.stitch-count {
  font-size: 11.5px;
  color: #7a8794;
  white-space: nowrap;
}
.dot {
  width: 12px;
  height: 12px;
  border-radius: 50%;
  flex: none;
}
.mode-tools {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  margin-bottom: 6px;
}
.check {
  font-size: 12.5px;
  color: #5b6b78;
  display: flex;
  align-items: center;
  gap: 4px;
}
.mode-hint {
  font-size: 12px;
  color: #1f6fb2;
  background: #eef5fb;
  border-radius: 8px;
  padding: 6px 9px;
  margin: 4px 0 10px;
}
.conflict-summary {
  color: #b3261e;
  font-size: 12.5px;
  background: #fdecec;
  border-radius: 8px;
  padding: 8px 10px;
}
.main {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-width: 0;
}
.view-switch {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}
.boards {
  display: grid;
  gap: 14px;
}
.boards.mode-both {
  grid-template-columns: 1fr 1fr;
}
.boards.mode-front,
.boards.mode-back {
  grid-template-columns: 1fr;
}
.legend {
  display: flex;
  gap: 14px;
  flex-wrap: wrap;
  font-size: 12.5px;
  color: #5b6b78;
  background: #fff;
  border: 1px solid #d8dee3;
  border-radius: 12px;
  padding: 10px 14px;
}
.legend span {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}
.legend .line {
  display: inline-block;
  width: 26px;
  height: 0;
  border-top: 3px solid #44525d;
}
.legend .line.dashed {
  border-top-style: dashed;
  opacity: 0.7;
}
.legend .mark {
  width: 11px;
  height: 11px;
  border-radius: 50%;
  display: inline-block;
}
.legend .filled {
  background: #44525d;
}
.legend .open {
  background: #fff;
  border: 2px solid #44525d;
}
.legend .knot {
  border: 2px dashed #b3401f;
  background: rgba(179, 64, 31, 0.08);
}
.legend .warn {
  color: #b3401f;
  font-weight: 700;
}
.placeholder {
  color: #5b6b78;
  font-size: 13px;
  line-height: 1.7;
}
.placeholder h2 {
  margin-bottom: 8px;
}
.btn {
  border: 1px solid #b9c4cc;
  background: #fff;
  border-radius: 9px;
  padding: 7px 13px;
  font-size: 13px;
  cursor: pointer;
  color: #23303a;
}
.btn:hover {
  background: #f0f4f7;
}
.btn.small {
  padding: 5px 10px;
  font-size: 12.5px;
}
.btn.ghost {
  color: #5b6b78;
}
.btn.pressed {
  background: #1f6fb2;
  border-color: #1f6fb2;
  color: #fff;
  font-weight: 600;
}
.mini {
  border: 1px solid #b9c4cc;
  background: #fff;
  border-radius: 7px;
  padding: 2px 7px;
  font-size: 12px;
  cursor: pointer;
}
.mini.danger {
  color: #b3261e;
  border-color: #ddb0ac;
}
@media (max-width: 1180px) {
  .workspace {
    grid-template-columns: 1fr;
  }
  .sidebar,
  .side-panel {
    position: static;
    max-height: none;
  }
  .boards.mode-both {
    grid-template-columns: 1fr;
  }
}
</style>
