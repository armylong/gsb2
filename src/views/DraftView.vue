<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { RouterLink } from 'vue-router'
import { useDrafts } from '../store/drafts'
import {
  navigateTo,
  nextSessionId,
  registerEditor,
  unregisterEditor,
  type EditorHandle
} from '../store/leaveGuard'
import type { ViewSnapshot } from '../types'

const props = defineProps<{ id: string }>()

const drafts = useDrafts()
const doc = computed(() => drafts.getDraft(props.id))

const textareaRef = ref<HTMLTextAreaElement | null>(null)
// 编辑稿仅活在内存里；保存成功才落 localStorage，刷新恢复的是已保存版本
const draft = ref(doc.value?.saved ?? '')
const dirty = computed(() => draft.value !== (doc.value?.saved ?? ''))
const sessionId = nextSessionId()

const handle: EditorHandle = {
  draftId: props.id,
  sessionId,
  isDirty: () => dirty.value,
  getValue: () => draft.value,
  getSaved: () => doc.value?.saved ?? '',
  snapshot(): ViewSnapshot {
    const el = textareaRef.value
    return {
      scrollTop: el?.scrollTop ?? 0,
      windowScrollY: window.scrollY,
      selectionStart: el?.selectionStart ?? 0,
      selectionEnd: el?.selectionEnd ?? 0
    }
  },
  restoreView(view: ViewSnapshot): void {
    void nextTick(() => {
      const el = textareaRef.value
      if (!el) return
      el.scrollTop = view.scrollTop
      window.scrollTo({ top: view.windowScrollY })
      try {
        el.setSelectionRange(view.selectionStart, view.selectionEnd)
      } catch {
        // 部分浏览器对 setSelectionRange 有类型约束，失败时保持焦点即可
      }
      el.focus({ preventScroll: true })
    })
  }
}

onMounted(() => registerEditor(handle))
onBeforeUnmount(() => unregisterEditor(handle))

// 直达不存在的草稿时回目录
watch(
  doc,
  (value) => {
    if (!value) navigateTo('/', '未知草稿兜底')
  },
  { immediate: true }
)

const otherDrafts = computed(() => drafts.list().filter((d) => d.id !== props.id))

function charDelta(): string {
  const base = doc.value?.saved.length ?? 0
  const diff = draft.value.length - base
  if (diff === 0) return '字数与已保存版本相同'
  return diff > 0 ? `比已保存版本多 ${diff} 字` : `比已保存版本少 ${-diff} 字`
}
</script>

<template>
  <section v-if="doc" class="page draft-page">
    <nav class="breadcrumb" aria-label="面包屑">
      <RouterLink to="/" custom v-slot="{ href }">
        <a :href="href" class="crumb-link" @click.prevent="navigateTo('/', '面包屑：目录')">目录</a>
      </RouterLink>
      <span class="crumb-sep">/</span>
      <span class="crumb-current">{{ doc.title }}</span>
    </nav>

    <header class="page-head draft-head">
      <div>
        <h2>{{ doc.title }}</h2>
        <p class="muted small">
          编辑会话 #{{ sessionId }} ·
          <span :class="dirty ? 'state-dirty' : 'state-clean'">
            {{ dirty ? '有未保存改动' : '与已保存版本一致' }}
          </span>
          · {{ charDelta() }}
        </p>
      </div>
      <div class="jump-links">
        <span class="muted small">同页跳草稿：</span>
        <RouterLink
          v-for="other in otherDrafts"
          :key="other.id"
          :to="`/drafts/${other.id}`"
          custom
          v-slot="{ href }"
        >
          <a
            :href="href"
            class="link-btn"
            @click.prevent="navigateTo(`/drafts/${other.id}`, `页内“跳草稿”链接 → ${other.title}`)"
          >
            {{ other.title }}
          </a>
        </RouterLink>
      </div>
    </header>

    <div class="editor-grid">
      <div class="editor-col">
        <label class="editor-label" for="draft-textarea">编辑区（改动只在离开并保存后才落库）</label>
        <textarea
          id="draft-textarea"
          ref="textareaRef"
          v-model="draft"
          class="editor"
          rows="20"
          spellcheck="false"
        ></textarea>
        <p class="muted small tip">
          提示：先点进文本中部、滚一滚再改字，然后触发离开并选择“留下”，检查选区与滚动是否回到原位。
        </p>
      </div>
      <div class="saved-col">
        <label class="editor-label">已保存版本（只读，用于失败时核对原稿）</label>
        <pre class="saved-box">{{ doc.saved }}</pre>
        <p class="muted small">
          最近保存时间：{{ new Date(doc.updatedAt).toLocaleTimeString('zh-CN', { hour12: false }) }}
        </p>
      </div>
    </div>
  </section>
</template>
