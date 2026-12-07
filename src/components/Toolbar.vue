<script setup lang="ts">
import { ref } from 'vue'
import { EXERCISES } from '../chem/exercises'
import {
  clearAutosave,
  exportExercise,
  exportSession,
  importFile,
} from '../store/persistence'
import { useStore } from '../store/useStore'

const store = useStore()
const fileInput = ref<HTMLInputElement | null>(null)
const message = ref<string | null>(null)
let messageTimer: ReturnType<typeof setTimeout> | null = null

function flash(text: string) {
  message.value = text
  if (messageTimer) clearTimeout(messageTimer)
  messageTimer = setTimeout(() => {
    message.value = null
  }, 2600)
}

function pickExercise(event: Event) {
  const id = (event.target as HTMLSelectElement).value
  store.loadExercise(id)
}

function onExportExercise() {
  exportExercise(store.state.equation)
  flash('题目文件已下载（未锁定系数已清空，锁定项保留为提示）')
}

function onExportSession() {
  exportSession(store.state.equation, store.state.selectedElement)
  flash('解题过程已下载，包含全部系数和当前查看的元素')
}

function triggerImport() {
  fileInput.value?.click()
}

async function onFileChosen(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  if (!file) return
  try {
    const imported = await importFile(file)
    store.restoreFromEquation(imported.equation, imported.equation.id)
    if (imported.type === 'session' && imported.selectedElement) {
      store.selectElement(imported.selectedElement)
    }
    flash(imported.type === 'exercise' ? '题目已打开，可以开始练习' : '解题过程已打开，继续讲解')
  } catch (err) {
    flash(err instanceof Error ? err.message : '文件打开失败')
  } finally {
    input.value = ''
  }
}

function onClearAutosave() {
  clearAutosave()
  flash('本地自动保存已清除')
}
</script>

<template>
  <div class="panel toolbar">
    <div class="toolbar-row">
      <label class="exercise-picker">
        <span class="muted">练习题</span>
        <select :value="store.state.exerciseId" @change="pickExercise">
          <option v-for="ex in EXERCISES" :key="ex.id" :value="ex.id">
            {{ ex.title }}
          </option>
          <option value="custom" disabled>—— 自定义题目请直接编辑分子式 ——</option>
        </select>
      </label>

      <div class="btn-group">
        <button :disabled="!store.canUndo.value" title="撤销（Ctrl/Cmd + Z）" @click="store.undo()">
          ↶ 撤销
        </button>
        <button :disabled="!store.canRedo.value" title="重做（Ctrl/Cmd + Shift + Z）" @click="store.redo()">
          ↷ 重做
        </button>
        <button @click="store.resetCurrentExercise()">重置本题</button>
      </div>

      <div class="btn-group">
        <button @click="onExportExercise">保存题目</button>
        <button @click="onExportSession">保存解题过程</button>
        <button class="primary" @click="triggerImport">打开文件</button>
        <input
          ref="fileInput"
          type="file"
          accept="application/json,.json"
          hidden
          @change="onFileChosen"
        />
      </div>
    </div>
    <div class="toolbar-row second">
      <button class="ghost" @click="onClearAutosave">清除本地自动保存</button>
      <span v-if="message" class="flash-message">{{ message }}</span>
      <span v-else class="muted">
        自动保存已开启：刷新页面不会丢失当前进度；撤销后正在查看的元素会保留。
      </span>
    </div>
  </div>
</template>

<style scoped>
.toolbar-row {
  display: flex;
  flex-wrap: wrap;
  gap: 12px;
  align-items: center;
  justify-content: space-between;
}

.toolbar-row.second {
  margin-top: 10px;
  padding-top: 10px;
  border-top: 1px dashed var(--line);
  justify-content: flex-start;
}

.exercise-picker {
  display: flex;
  align-items: center;
  gap: 8px;
}

select {
  font: inherit;
  padding: 6px 10px;
  border-radius: 8px;
  border: 1px solid var(--line);
  background: #fff;
}

.btn-group {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}

.flash-message {
  color: var(--primary);
  font-size: 13px;
  font-weight: 600;
}
</style>
