<script setup lang="ts">
import { computed, ref } from 'vue'
import type { LayoutLine, LayoutResult, WordToken } from '../engine/types'

const props = defineProps<{
  token: WordToken | null
  siblings: WordToken[]
  overrideOf: (t: WordToken) => number[] | undefined
  wideLayout: LayoutResult
  narrowLayout: LayoutResult
  selectedLineKey: string | null
  pushInfo: { tokenId: string; wideLine: number; narrowLine: number; origin?: string; hard?: boolean } | null
}>()

const emit = defineEmits<{
  setBreaks: [t: WordToken, indices: number[]]
  reset: [t: WordToken]
  selectToken: [id: string]
}>()

const newBreak = ref('')
const inputError = ref('')

const originLabel: Record<string, string> = {
  dictionary: '词表软断点',
  hard: '原文硬连字符',
  custom: '本次出现自定义',
}

/** 该词在两栏中出现的行号 */
const tokenLines = computed(() => {
  if (!props.token) return null
  const find = (layout: LayoutResult): { line: number; split: boolean } | null => {
    for (const line of layout.lines) {
      const fs = line.fragments.filter((f) => f.tokenId === props.token!.id)
      if (fs.length) {
        return { line: line.index, split: fs.some((f) => f.hyphen !== 'none') }
      }
    }
    return null
  }
  return { wide: find(props.wideLayout), narrow: find(props.narrowLayout) }
})

const selectedLine = computed<{ col: string; line: LayoutLine } | null>(() => {
  if (!props.selectedLineKey) return null
  const [col, id] = props.selectedLineKey.split(':')
  const layout = col === 'wide' ? props.wideLayout : props.narrowLayout
  const line = layout.lines.find((l) => l.id === id)
  return line ? { col: col === 'wide' ? '大栏' : '小栏', line } : null
})

function candidatePositions(t: WordToken): number[] {
  // 字母核心内部、字符之间的全部可尝试位置（用户输入辅助）
  const out: number[] = []
  for (let i = t.coreStart + 2; i <= t.coreEnd - 2; i++) out.push(i)
  return out
}

function addBreak(t: WordToken): void {
  const idx = Number(newBreak.value)
  const current = props.overrideOf(t) ?? t.breaks.map((b) => b.index)
  if (!Number.isInteger(idx) || idx <= t.coreStart || idx >= t.coreEnd) {
    inputError.value = `断点位置需是 ${t.coreStart + 1}–${t.coreEnd - 1} 之间的字符间隙序号`
    return
  }
  if (current.includes(idx)) {
    inputError.value = '该位置已是断点'
    return
  }
  inputError.value = ''
  emit('setBreaks', t, [...current, idx])
  newBreak.value = ''
}

function removeBreak(t: WordToken, index: number): void {
  const current = (props.overrideOf(t) ?? t.breaks.map((b) => b.index)).filter(
    (i) => i !== index,
  )
  emit('setBreaks', t, current)
}
</script>

<template>
  <aside class="inspector">
    <h2>检视面板</h2>

    <div v-if="pushInfo" class="card push-card">
      <h3>第一个被挤到下一行的词</h3>
      <p>
        大栏第 {{ pushInfo.wideLine + 1 }} 行 → 小栏第 {{ pushInfo.narrowLine + 1 }} 行
      </p>
      <p v-if="pushInfo.origin" class="origin">
        断点来源：
        <b>{{ originLabel[pushInfo.origin] }}</b>
        <span v-if="pushInfo.hard">（原文连字符，复制保留）</span>
        <span v-else>（行尾临时连字符，复制去除）</span>
      </p>
      <button class="mini-btn" type="button" @click="emit('selectToken', pushInfo.tokenId)">
        在检视中打开
      </button>
    </div>

    <div v-if="token" class="card">
      <h3>选中的词（第 {{ token.occurrence + 1 }} 次出现）</h3>
      <p class="word-text">“{{ token.text }}”</p>
      <p class="meta">源文偏移 {{ token.start }}–{{ token.end }}</p>
      <p v-if="token.unbreakable" class="badge-unbreakable">整段编号 · 不可断</p>

      <template v-else>
        <h4>当前生效断点</h4>
        <ul v-if="token.breaks.length" class="break-list">
          <li v-for="b in token.breaks" :key="b.index">
            <code>{{ token.text.slice(0, b.index) }}-|{{ token.text.slice(b.index) }}</code>
            <span class="tag" :class="`tag-${b.origin}`">{{ originLabel[b.origin] }}</span>
            <button
              v-if="!b.hard"
              class="mini-btn x"
              type="button"
              @click="removeBreak(token, b.index)"
              title="删除该断点（转为本次出现自定义）"
            >
              ×
            </button>
          </li>
        </ul>
        <p v-else class="meta">无合法断点（栏宽不足时将整段溢出）</p>

        <h4>仅调整这一次出现</h4>
        <p class="meta">
          可加断点位置（字符间隙）：{{ candidatePositions(token).join(', ') }}
        </p>
        <div class="add-row">
          <input v-model="newBreak" type="number" :placeholder="`${token.coreStart + 1}`" />
          <button class="mini-btn" type="button" @click="addBreak(token)">加断点</button>
        </div>
        <p v-if="inputError" class="error">{{ inputError }}</p>
        <button
          v-if="overrideOf(token) !== undefined"
          class="mini-btn"
          type="button"
          @click="emit('reset', token)"
        >
          恢复词表/原文规则
        </button>

        <h4>同形词的其他出现</h4>
        <ul class="sib-list">
          <li v-for="s in siblings" :key="s.id">
            <button
              class="link-btn"
              :class="{ active: s.id === token.id }"
              type="button"
              @click="emit('selectToken', s.id)"
            >
              第 {{ s.occurrence + 1 }} 次 · 偏移 {{ s.start }}
              <span v-if="overrideOf(s) !== undefined">（已单独调整）</span>
              <span v-else>（走原规则）</span>
            </button>
          </li>
        </ul>

        <h4>在两栏中的位置</h4>
        <p class="meta" v-if="tokenLines">
          大栏：第 {{ tokenLines.wide?.line !== undefined ? tokenLines.wide.line + 1 : '—' }} 行
          <em v-if="tokenLines.wide?.split">（断行）</em>
          ｜ 小栏：第 {{ tokenLines.narrow?.line !== undefined ? tokenLines.narrow.line + 1 : '—' }} 行
          <em v-if="tokenLines.narrow?.split">（断行）</em>
        </p>
      </template>
    </div>

    <div v-if="selectedLine" class="card">
      <h3>选中的行（{{ selectedLine.col }} 第 {{ selectedLine.line.index + 1 }} 行）</h3>
      <p class="meta">本行使用的源文字符区间：</p>
      <ul class="src-list">
        <li v-for="(f, i) in selectedLine.line.fragments" :key="i">
          <code>{{ f.text === ' ' ? '␠' : f.text }}</code>
          <span class="meta">
            源文 {{ f.srcStart }}–{{ f.srcEnd }}
            <b v-if="f.hyphen === 'soft'" class="tag tag-dictionary">临时连字符</b>
            <b v-if="f.hyphen === 'hard'" class="tag tag-hard">原文连字符</b>
            <b v-if="f.overflow" class="tag tag-overflow">溢出</b>
          </span>
        </li>
      </ul>
    </div>

    <div v-if="!token && !selectedLine && !pushInfo" class="card empty">
      <p>点击源文中的词、校样里的词或某一行，即可查看断点来源与源文字符对应关系。</p>
    </div>
  </aside>
</template>
