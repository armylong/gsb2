<template>
  <g v-if="t?.grained" class="grain-lines">
    <line
      v-for="i in lineCount"
      :key="i"
      :x1="p.x + 3"
      :x2="p.x + box.w - 3"
      :y1="p.y + (box.h * i) / (lineCount + 1)"
      :y2="p.y + (box.h * i) / (lineCount + 1)"
    />
  </g>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import type { Piece } from '../types';
import { pieceBoxSize } from '../geometry';
import { getType } from '../store';

const props = defineProps<{ piece: Piece }>();
const p = props.piece;
const t = computed(() => getType(p.typeId));
const box = computed(() => pieceBoxSize(t.value!, p.rotation));
const lineCount = computed(() => Math.max(2, Math.min(6, Math.round(box.value.h / 12))));
</script>
