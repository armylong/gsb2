<template>
  <div class="print-area">
    <div v-for="sheet in sheets" :key="sheet.id" class="print-page">
      <div class="print-title">{{ sheet.name }}</div>
      <div class="print-meta">
        板尺寸 {{ sheet.w }}×{{ sheet.h }}mm ｜ 已放 {{ piecesOn(sheet.id).length }} 块
        <template v-if="sheet.parentId">
          ｜ 余料，来自 {{ getSheet(sheet.parentId)?.name }}（原位 {{ sheet.originInParent?.x }},
          {{ sheet.originInParent?.y }}mm）
        </template>
      </div>
      <svg
        class="print-svg"
        :width="`${sheet.w}mm`"
        :height="`${sheet.h + 16}mm`"
        :viewBox="`0 -16 ${sheet.w} ${sheet.h + 16}`"
      >
        <rect x="0" y="0" :width="sheet.w" :height="sheet.h" fill="#f0e8d6" stroke="#333" stroke-width="0.6" />
        <rect
          v-for="(hole, i) in sheet.holes"
          :key="i"
          :x="hole.x"
          :y="hole.y"
          :width="hole.w"
          :height="hole.h"
          fill="#555"
          stroke="#222"
          stroke-width="0.4"
        />
        <g v-for="p in piecesOn(sheet.id)" :key="p.id">
          <rect
            :x="p.x"
            :y="p.y"
            :width="box(p).w"
            :height="box(p).h"
            :fill="getType(p.typeId)?.color ?? '#999'"
            stroke="#222"
            stroke-width="0.5"
          />
          <text
            :x="p.x + box(p).w / 2"
            :y="p.y + box(p).h / 2 + 2.5"
            font-size="8"
            text-anchor="middle"
          >{{ getType(p.typeId)?.name }} {{ p.rotation }}°</text>
          <text
            :x="p.x + 2"
            :y="p.y + 9"
            font-size="7"
          >{{ box(p).w }}×{{ box(p).h }}</text>
        </g>
        <!-- 真实尺寸标注 -->
        <line :x1="0" :y1="-10" :x2="sheet.w" :y2="-10" stroke="#333" stroke-width="0.3" />
        <line x1="0" :y1="-12" x2="0" :y2="-8" stroke="#333" stroke-width="0.3" />
        <line :x1="sheet.w" :y1="-12" :x2="sheet.w" :y2="-8" stroke="#333" stroke-width="0.3" />
        <text :x="sheet.w / 2" :y="-12" font-size="8" text-anchor="middle">{{ sheet.w }} mm</text>
      </svg>
    </div>
  </div>
</template>

<script setup lang="ts">
import type { Piece, Rotation } from '../types';
import { pieceBoxSize } from '../geometry';
import { getSheet, getType, pieces, sheets } from '../store';

function piecesOn(sheetId: string): Piece[] {
  return pieces.filter((p) => p.sheetId === sheetId);
}
function box(p: Piece): { w: number; h: number } {
  return pieceBoxSize(getType(p.typeId)!, p.rotation as Rotation);
}
</script>
