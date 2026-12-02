<script setup lang="ts">
import { computed } from 'vue'
import type { Problem } from '../core/types'
import { locateProblem, remarkFromProblem, resolveProblem } from '../store'

const props = defineProps<{ problems: Problem[] }>()

function contextParts(ctx: string): { text: string; lost: boolean }[] {
  const parts: { text: string; lost: boolean }[] = []
  const re = /【([^】]*)】/g
  let last = 0
  let m: RegExpExecArray | null
  while ((m = re.exec(ctx)) !== null) {
    if (m.index > last) parts.push({ text: ctx.slice(last, m.index), lost: false })
    parts.push({ text: m[1], lost: true })
    last = m.index + m[0].length
  }
  if (last < ctx.length) parts.push({ text: ctx.slice(last), lost: false })
  return parts
}

const count = computed(() => props.problems.length)
</script>

<template>
  <div v-if="count" class="problem-banner">
    <div class="problem-banner-title">⚠ 本段有 {{ count }} 处标注位置需要确认（改稿时被删/替换的字）</div>
    <div v-for="p in problems" :key="p.id" class="problem-item">
      <div class="problem-body">
        <div class="problem-context">
          <span class="reason-tag" :class="p.reason" style="margin-right:6px">
            {{ p.reason === 'replaced' ? '替换' : '删除' }}
          </span>
          原读音 <span class="problem-reading">{{ p.reading }}</span>：
          <template v-for="(part, i) in contextParts(p.context)" :key="i">
            <span v-if="part.lost" class="lost-mark">{{ part.text }}</span>
            <span v-else>{{ part.text }}</span>
          </template>
        </div>
      </div>
      <div class="problem--actions">
        <button class="btn btn-sm btn-primary" @click="locateProblem(p)">定位</button>
        <button class="btn btn-sm" @click="remarkFromProblem(p)">重标</button>
        <button class="btn btn-sm btn-ghost" title="标记为已处理" @click="resolveProblem(p.id)">忽略</button>
      </div>
    </div>
  </div>
</template>
