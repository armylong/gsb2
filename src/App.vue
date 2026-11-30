<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from 'vue'
import PageLocator from './components/PageLocator.vue'
import PrintArea from './components/PrintArea.vue'
import ReaderView from './components/ReaderView.vue'
import SettingsPanel from './components/SettingsPanel.vue'
import SheetCard from './components/SheetCard.vue'
import { useProofState, type PrintScope, type Settings } from './composables/useProofState'

const {
  settings,
  volumes,
  canUndo,
  update,
  undo,
  resetAll,
  selectedPage,
  activeVolume,
  printScope,
  autoSizes,
  effectiveSizes,
} = useProofState()

const tab = ref<'sheets' | 'reader'>('sheets')
const affectedVols = ref<Set<number>>(new Set())

const currentVolume = computed(() => volumes.value[activeVolume.value] ?? volumes.value[0])

watch(volumes, () => {
  if (activeVolume.value >= volumes.value.length) activeVolume.value = 0
})

function onAffected(v: Set<number>) {
  affectedVols.value = v
}

function pickPage(page: number) {
  selectedPage.value = page
  // 若选中页属于别的册,自动切过去
  const vi = volumes.value.findIndex((v) => v.realPages.includes(page))
  if (vi >= 0) activeVolume.value = vi
}

// ---------- 打印 ----------
function triggerPrint(scope: PrintScope) {
  printScope.value = scope
  // 等 DOM 更新出打印区后再唤起浏览器打印
  requestAnimationFrame(() => {
    window.print()
  })
}
function printSheet(vi: number, si: number) {
  triggerPrint({ kind: 'sheet', volume: vi, sheet: si })
}
function printVolume(vi: number) {
  triggerPrint({ kind: 'volume', volume: vi })
}
function onAfterPrint() {
  printScope.value = { kind: 'none' }
}
window.addEventListener('afterprint', onAfterPrint)
onUnmounted(() => window.removeEventListener('afterprint', onAfterPrint))

const totalBlanks = computed(() => volumes.value.reduce((a, v) => a + v.blanks.length, 0))
</script>

<template>
  <div class="app-shell">
    <SettingsPanel
      :settings="settings"
      :can-undo="canUndo"
      :auto-sizes="autoSizes"
      :effective-sizes="effectiveSizes"
      @update="(p: Partial<Settings>) => update(p)"
      @undo="undo"
      @reset="resetAll"
      @affected="onAffected"
    />

    <main class="main no-print">
      <div class="topbar">
        <div class="tabs">
          <button :class="{ on: tab === 'sheets' }" @click="tab = 'sheets'">纸张摊开图</button>
          <button :class="{ on: tab === 'reader' }" @click="tab = 'reader'">读者翻页预览</button>
        </div>
        <div v-if="volumes.length > 1" class="vol-tabs">
          <button
            v-for="(v, i) in volumes"
            :key="i"
            :class="{ on: i === activeVolume }"
            @click="activeVolume = i"
          >
            第 {{ i + 1 }} 册 · {{ v.realPages.length }}页 + {{ v.blanks.length }}白
          </button>
        </div>
        <button
          v-if="currentVolume"
          class="btn primary"
          style="margin-left: auto"
          @click="printVolume(activeVolume)"
        >
          打印整册({{ currentVolume.sheets.length }} 张)
        </button>
      </div>

      <p class="hint" style="margin: 0 0 14px">
        共 {{ settings.pageCount }} 个真实内页,补白 {{ totalBlanks }} 页,
        分 {{ volumes.length }} 册;
        {{ settings.direction === 'ltr' ? '左翻' : '右翻' }} /
        {{ settings.flipAxis === 'vertical' ? '竖翻长边' : '横翻短边' }}。
      </p>

      <PageLocator
        :volumes="volumes"
        :page="selectedPage"
        :direction="settings.direction"
        :flip-axis="settings.flipAxis"
      />

      <div v-if="currentVolume?.exceedsLimit" class="warn" style="margin-bottom: 12px">
        ⚠ 本册 {{ currentVolume.sheets.length }} 张,超过单册 {{ settings.maxSheetsPerVolume }}
        张的上限,请在左侧调整拆分点。
      </div>

      <template v-if="tab === 'sheets' && currentVolume">
        <SheetCard
          v-for="sheet in currentVolume.sheets"
          :key="sheet.indexInVolume"
          :sheet="sheet"
          :flip-axis="settings.flipAxis"
          :selected-page="selectedPage"
          :affected="affectedVols.has(currentVolume.index)"
          @pick="pickPage"
          @print-sheet="printSheet(currentVolume.index, sheet.indexInVolume)"
        />
      </template>

      <ReaderView
        v-else-if="tab === 'reader' && currentVolume"
        :key="currentVolume.index"
        :volume="currentVolume"
        :direction="settings.direction"
        :selected-page="selectedPage"
        @pick="pickPage"
      />
    </main>

    <PrintArea :volumes="volumes" :scope="printScope" />
  </div>
</template>
