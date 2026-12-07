<template>
  <div :class="['board-block', sheet.parentId ? 'child' : '']">
    <div class="board-head">
      <span class="title">{{ sheet.name }}</span>
      <span class="stat">
        已放 {{ stats.count }} 块 ｜ 用料 {{ (stats.used / 100).toFixed(1) }}cm² ｜
        可用 {{ (stats.usable / 100).toFixed(1) }}cm²
      </span>
      <span v-if="sheet.parentId" class="origin" :title="sheet.note">
        ↳ 来自 {{ parentName }}（原位 {{ sheet.originInParent?.x }}, {{ sheet.originInParent?.y }}）
      </span>
      <span class="spacer" />
      <button
        class="tiny"
        :disabled="cutActiveOnOther"
        @click="$emit('start-cut', sheet.id)"
      >切余料</button>
    </div>
    <BoardCanvas :sheet="sheet" :scale="scale" />
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import type { Sheet } from '../types';
import BoardCanvas from './BoardCanvas.vue';
import { cut, getSheet, sheetStats } from '../store';

const props = defineProps<{ sheet: Sheet; scale: number }>();
defineEmits<{ (e: 'start-cut', id: string): void }>();

const stats = computed(() => sheetStats(props.sheet.id));
const parentName = computed(() =>
  props.sheet.parentId ? getSheet(props.sheet.parentId)?.name ?? '未知板' : '',
);
const cutActiveOnOther = computed(() => cut.value !== null && cut.value.sheetId !== props.sheet.id);
</script>
