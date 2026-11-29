<script setup lang="ts">
import { inject } from 'vue'
import { SAMPLE_DOCS } from '../engine/samples'
import { STORE_KEY } from '../injection'

const store = inject(STORE_KEY)!

function printPage(): void {
  window.print()
}
</script>

<template>
  <header class="app-header no-print">
    <h1>🧶 针织图解逐行走行器</h1>
    <div class="doc-select">
      <button
        v-for="d in SAMPLE_DOCS"
        :key="d.id"
        :class="{ active: store.docId.value === d.id }"
        @click="store.switchDoc(d.id)"
      >
        {{ d.name }}
      </button>
    </div>
    <span class="tag">{{ store.doc.value.mode === 'flat' ? '往返织 · 逐行换向' : '顺向织 · 始终同向' }}</span>
    <span style="flex: 1" />
    <button class="primary" @click="printPage">🖨️ 打印逐行读法</button>
  </header>
</template>
