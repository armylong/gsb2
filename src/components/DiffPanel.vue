<script setup lang="ts">
import type { CompareMode, DiffExplanation, Token } from '../domain/types'
import { modeName } from '../domain/sort'

defineProps<{
  diff: DiffExplanation | null
  selectedCount: number
  mode: CompareMode
}>()

const emit = defineEmits<{ (e: 'mode', mode: CompareMode): void }>()

const modes: CompareMode[] = ['literal', 'numeric', 'custom']

function chipClass(token: Token, index: number, diffIndex: number): string {
  const base = token.kind === 'num' ? 'num' : token.kind === 'space' ? 'space' : ''
  return `${base} ${index === diffIndex ? 'diff' : ''}`.trim()
}

function tokenText(token: Token): string {
  if (token.kind === 'space') return token.raw === '　' ? '␣全角' : '␣空格'
  return token.raw
}
</script>

<template>
  <div class="panel">
    <div class="section-head">
      <h2>两项首次分歧解释</h2>
      <select :value="mode" @change="emit('mode', ($event.target as HTMLSelectElement).value as CompareMode)">
        <option v-for="m in modes" :key="m" :value="m">{{ modeName(m) }}</option>
      </select>
    </div>

    <p v-if="selectedCount < 2" class="muted">
      在任一序列里点选两项(再点可取消), 这里会显示它们第一个有区别的片段。中文、数字前的零和中间空格都保留在解释里。
    </p>

    <div v-else-if="diff" class="explain-box">
      <p v-for="(line, i) in diff.lines.slice(0, 3)" :key="i" class="muted" style="font-size: 12px">{{ line }}</p>

      <h3 style="margin-bottom: 4px">「{{ diff.aTokens.map(tokenText).join('') || '∅' }}」的片段</h3>
      <div class="token-row">
        <span
          v-for="(t, i) in diff.aTokens"
          :key="i"
          class="token-chip"
          :class="chipClass(t, i, diff.firstDiffIndex)"
          >{{ tokenText(t) }}</span
        >
      </div>

      <h3 style="margin-bottom: 4px">「{{ diff.bTokens.map(tokenText).join('') || '∅' }}」的片段</h3>
      <div class="token-row">
        <span
          v-for="(t, i) in diff.bTokens"
          :key="i"
          class="token-chip"
          :class="chipClass(t, i, diff.firstDiffIndex)"
          >{{ tokenText(t) }}</span
        >
      </div>

      <p v-for="(line, i) in diff.lines.slice(3)" :key="`l-${i}`">{{ line }}</p>
    </div>
  </div>
</template>
