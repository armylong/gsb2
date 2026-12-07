<script setup lang="ts">
import { computed } from 'vue'
import { parseFormula } from '../chem/parser'

const props = defineProps<{
  formula: string
  /** 出错的字符索引，用于在原始输入上叠加高亮 */
  forceErrorIndex?: number | null
}>()

const parsed = computed(() => parseFormula(props.formula))
const errorIndex = computed(() => props.forceErrorIndex ?? parsed.value.error?.index ?? null)
const errorLength = computed(() => parsed.value.error?.length ?? 1)

/** 渲染态：优先用解析出的 token，错误后的残段以普通文本展示并标红 */
const segments = computed(() => {
  const p = parsed.value
  if (p.ok) return p.tokens
  return p.tokens
})
</script>

<template>
  <span class="formula" :class="{ 'formula-bad': !parsed.ok }">
    <template v-for="(tok, i) in segments" :key="i">
      <sub v-if="tok.kind === 'subscript'" class="subscript">{{ tok.text }}</sub>
      <span
        v-else-if="tok.kind === 'text'"
        class="error-text"
        :title="parsed.error?.message"
        >{{ tok.text }}</span
      >
      <span v-else>{{ tok.text }}</span>
    </template>
    <span
      v-if="!parsed.ok && errorIndex !== null && formula.length > 0"
      class="error-caret"
      :style="{ left: `${Math.min(errorIndex + errorLength, formula.length)}ch` }"
      :title="parsed.error?.message"
      >^</span
    >
  </span>
</template>

<style scoped>
.formula {
  position: relative;
  font-family: 'STIX Two Text', 'Times New Roman', serif;
  font-size: 19px;
  letter-spacing: 0.5px;
  white-space: nowrap;
}

.subscript {
  font-size: 12px;
}

.formula-bad {
  color: var(--bad);
}

.error-text {
  text-decoration: underline wavy var(--bad);
  text-underline-offset: 3px;
}

.error-caret {
  position: absolute;
  top: 100%;
  color: var(--bad);
  font-size: 12px;
  line-height: 1;
  transform: translateX(-50%);
}
</style>
