<script setup lang="ts">
import { autoReasonLabels } from '../merge/labels'
import type { AutoBlock } from '../merge/types'

defineProps<{ block: AutoBlock }>()
</script>

<template>
  <article class="block-card auto-card">
    <header class="block-head">
      <span class="block-id">{{ block.blockId }}</span>
      <span class="block-badge auto-badge">自动合并</span>
      <span class="reason-label">{{ autoReasonLabels[block.reason].label }}</span>
    </header>
    <p class="reason-hint muted">{{ autoReasonLabels[block.reason].hint }}</p>
    <div v-if="block.paras.length" class="auto-paras">
      <p v-for="para in block.paras" :key="para.id" class="merged-para">
        <span class="inline-id">{{ para.id }}</span>{{ para.text }}
      </p>
    </div>
    <p v-else class="muted deleted-note">（该段在合并稿中删除，不保留内容）</p>
  </article>
</template>
