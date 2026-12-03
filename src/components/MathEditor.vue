<script setup lang="ts">
import { computed, ref } from 'vue'
import MathRow from './MathRow.vue'
import { useMathEditor } from '../model/useMathEditor'
import type { RowNode } from '../model/mathModel'
import { findEmptySlot } from '../model/mathModel'

const props = defineProps<{
  initial?: RowNode
  title?: string
}>()

const emit = defineEmits<{
  submit: [text: string]
}>()

const editor = useMathEditor(props.initial)
const rootEl = ref<HTMLElement | null>(null)
const pasteOpen = ref(false)
const pasteText = ref('')
const exportText = ref('')
const submitted = ref<string | null>(null)

const emptyPath = computed(() => findEmptySlot(editor.doc.value))
const canSubmit = computed(() => editor.isComplete.value)

function focusEditor() {
  rootEl.value?.focus()
}

function onKeydown(e: KeyboardEvent) {
  // 输入法组合中不拦截
  if (e.isComposing) return

  const key = e.key
  const ctrl = e.metaKey || e.ctrlKey

  if (ctrl && key.toLowerCase() === 'z' && !e.shiftKey) {
    e.preventDefault()
    editor.undoEdit()
    return
  }
  if (ctrl && (key.toLowerCase() === 'y' || (key.toLowerCase() === 'z' && e.shiftKey))) {
    e.preventDefault()
    editor.redoEdit()
    return
  }
  if (ctrl && key.toLowerCase() === 'v') {
    // 交给浏览器 paste 事件处理
    return
  }
  if (ctrl && key.toLowerCase() === 'c') return

  switch (key) {
    case 'ArrowLeft':
      e.preventDefault()
      editor.left(e.shiftKey)
      return
    case 'ArrowRight':
      e.preventDefault()
      editor.right(e.shiftKey)
      return
    case 'ArrowUp':
      e.preventDefault()
      editor.up()
      return
    case 'ArrowDown':
      e.preventDefault()
      editor.down()
      return
    case 'Home':
      e.preventDefault()
      editor.home()
      return
    case 'End':
      e.preventDefault()
      editor.end()
      return
    case 'Backspace':
      e.preventDefault()
      editor.del()
      return
    case 'Delete':
      e.preventDefault()
      editor.delForward()
      return
    case '/':
      e.preventDefault()
      editor.insert('fraction')
      return
    case '^':
      e.preventDefault()
      editor.insert('power')
      return
    case 'Enter':
      e.preventDefault()
      trySubmit()
      return
    case 'Escape':
      rootEl.value?.blur()
      return
  }

  // 单字符输入
  if (key.length === 1) {
    e.preventDefault()
    editor.typeChar(key)
  }
}

function onPaste(e: ClipboardEvent) {
  const raw = e.clipboardData?.getData('text/plain')
  if (!raw) return
  e.preventDefault()
  applyPaste(raw)
}

function applyPaste(raw: string) {
  const ok = editor.pasteText(raw)
  if (!ok) {
    pasteText.value = raw
    pasteOpen.value = true
  }
}

function doExport() {
  exportText.value = editor.exportText()
}

function copyExport() {
  doExport()
  navigator.clipboard?.writeText(exportText.value).catch(() => {})
}

function doPasteFromBox() {
  if (!pasteText.value.trim()) return
  applyPaste(pasteText.value)
  if (!editor.pasteError.value) pasteOpen.value = false
}

function trySubmit() {
  // 试填页只有完整时才确认送出
  if (!canSubmit.value) return
  const text = editor.exportText()
  submitted.value = text
  emit('submit', text)
}

defineExpose({ editor, focusEditor })

function markError(err: { source: string; position: number; length: number }): string {
  const before = err.source.slice(0, err.position)
  const at = err.source.slice(err.position, err.position + err.length) || ' '
  const after = err.source.slice(err.position + err.length)
  return `${before}【${at}】${after}`
}
</script>

<template>
  <section class="math-editor">
    <header v-if="title" class="editor-title">
      <h3>{{ title }}</h3>
      <span class="status" :class="{ ok: canSubmit, bad: !canSubmit }">
        {{ canSubmit ? '式子完整，可送出' : '还有空槽没填' }}
      </span>
    </header>

    <div
      ref="rootEl"
      class="editor-canvas"
      tabindex="0"
      @keydown="onKeydown"
      @paste="onPaste"
      @click="focusEditor"
    >
      <MathRow :row="editor.doc.value" :path="[]" :editor="editor" :depth="0" />
    </div>

    <div v-if="emptyPath" class="empty-tip">
      提示：还有空的结构槽（分子/分母/底数/指数/括号），填完才能送出。空槽在画面上有浅色占位。
    </div>

    <div class="toolbar">
      <button type="button" @click="editor.insert('fraction')">分数 a/b（快捷键 /）</button>
      <button type="button" @click="editor.insert('power')">乘方 a^b（快捷键 ^）</button>
      <button type="button" @click="editor.insert('paren')">括号 ( )</button>
      <span class="toolbar-sep"></span>
      <button type="button" :disabled="!editor.selection.value" @click="editor.wrap('fraction')">
        选区包成分数
      </button>
      <button type="button" :disabled="!editor.selection.value" @click="editor.wrap('paren')">
        选区包括号
      </button>
      <button type="button" :disabled="!editor.selection.value" @click="editor.wrap('power')">
        选区包成乘方
      </button>
      <span class="toolbar-sep"></span>
      <button type="button" :disabled="!editor.undoable.value" @click="editor.undoEdit()">
        撤销 ⌘Z
      </button>
      <button type="button" :disabled="!editor.redoable.value" @click="editor.redoEdit()">
        重做 ⌘⇧Z
      </button>
    </div>

    <div class="io-row">
      <button type="button" @click="doExport">导出纯文本</button>
      <input v-model="exportText" readonly placeholder="点导出后显示，可复制" />
      <button type="button" @click="copyExport">复制</button>
      <button type="button" @click="pasteOpen = true">粘贴文本…</button>
      <button
        type="button"
        class="submit"
        :disabled="!canSubmit"
        @click="trySubmit"
      >
        确认送出
      </button>
    </div>

    <div v-if="submitted" class="submitted">已送出：<code>{{ submitted }}</code></div>

    <!-- 粘贴对话框 -->
    <div v-if="pasteOpen" class="modal-mask" @click.self="pasteOpen = false">
      <div class="modal">
        <h4>粘贴纯文本式子</h4>
        <p class="hint">
          约定：<code>a^b</code> 乘方、<code>a/b</code> 分数、<code>*</code> 乘号；分数里的加减会用括号分清。
        </p>
        <textarea v-model="pasteText" rows="3" placeholder="例如 (a+b)/(c-d)+1"></textarea>
        <div v-if="editor.pasteError.value" class="paste-error">
          <strong>解析失败，原式已保留：</strong>
          <div>{{ editor.pasteError.value.message }}</div>
          <div class="error-pos">
            位置 {{ editor.pasteError.value.position }}：
            <code>{{ markError(editor.pasteError.value!) }}</code>
          </div>
        </div>
        <div class="modal-actions">
          <button type="button" @click="pasteOpen = false">取消</button>
          <button type="button" class="primary" @click="doPasteFromBox">贴入并继续编辑</button>
        </div>
      </div>
    </div>
  </section>
</template>
