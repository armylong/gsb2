<script setup lang="ts">
import { computed } from 'vue'
import type { Thread } from '../domain/types'

const props = defineProps<{
  thread: Thread | undefined
  playIndex: number
  playing: boolean
  autoFlip: boolean
  currentFrom: 'front' | 'back' | null
  currentTo: 'front' | 'back' | null
  currentHoleId: number | null
}>()

const emit = defineEmits<{
  (e: 'step', delta: number): void
  (e: 'reset'): void
  (e: 'toggle-play'): void
  (e: 'toggle-auto-flip', value: boolean): void
}>()

const total = computed(() => props.thread?.stitches.length ?? 0)
const atEnd = computed(() => props.playIndex >= total.value - 1)
const atStart = computed(() => props.playIndex <= -1)

function sideName(side: 'front' | 'back' | null): string {
  if (side === 'front') return '正面'
  if (side === 'back') return '反面'
  return '—'
}
</script>

<template>
  <div class="play-bar">
    <div class="play-controls">
      <button class="ctrl" :disabled="atStart" @click="emit('step', -1)" title="上一针">
        ‹ 上一针
      </button>
      <button class="ctrl primary" :disabled="total === 0" @click="emit('toggle-play')">
        {{ playing ? '暂停' : playIndex >= 0 && !atEnd ? '继续' : '自动播放' }}
      </button>
      <button class="ctrl" :disabled="atEnd" @click="emit('step', 1)" title="下一针">
        下一针 ›
      </button>
      <button class="ctrl" @click="emit('reset')">回到起针</button>
      <label class="auto-flip">
        <input
          type="checkbox"
          :checked="autoFlip"
          @change="emit('toggle-auto-flip', ($event.target as HTMLInputElement).checked)"
        />
        单面板时跟着线头自动翻面
      </label>
    </div>

    <div class="play-status">
      <template v-if="thread && total > 0">
        <span v-if="playIndex < 0" class="status-line">
          准备起针:线头在
          <b>{{ thread.stitches[0].dir === 'down' ? '正面' : '反面' }}</b>
          ,将从 {{ thread.stitches[0].holeId }} 号孔穿第一针
        </span>
        <span v-else class="status-line">
          第 <b>{{ playIndex + 1 }}</b> / {{ total }} 针 ·
          停在 <b class="hole-badge">{{ currentHoleId }} 号孔</b> ·
          <b :class="currentFrom">{{ sideName(currentFrom) }}</b>
          →
          <b :class="currentTo">{{ sideName(currentTo) }}</b>
          <span class="now-side">当前线头在{{ sideName(currentTo) }}</span>
        </span>
      </template>
      <span v-else class="status-line muted">这根线还没有针脚</span>
    </div>
  </div>
</template>

<style scoped>
.play-bar {
  display: flex;
  align-items: center;
  gap: 18px;
  flex-wrap: wrap;
  background: #fff;
  border: 1px solid #cfd8df;
  border-radius: 14px;
  padding: 10px 16px;
}
.play-controls {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.ctrl {
  border: 1px solid #b9c4cc;
  background: #fff;
  border-radius: 8px;
  padding: 6px 12px;
  cursor: pointer;
  font-size: 13px;
}
.ctrl:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
.ctrl.primary {
  background: #1f6fb2;
  border-color: #1f6fb2;
  color: #fff;
  font-weight: 600;
}
.auto-flip {
  font-size: 12.5px;
  color: #5b6b78;
  display: flex;
  align-items: center;
  gap: 4px;
}
.play-status {
  font-size: 13.5px;
  color: #44525d;
}
.status-line b {
  font-weight: 700;
}
.hole-badge {
  display: inline-block;
  background: #fff4d6;
  border: 1px solid #e5cf92;
  border-radius: 7px;
  padding: 1px 8px;
}
.front {
  color: #23578a;
}
.back {
  color: #9a5a1d;
}
.now-side {
  margin-left: 8px;
  color: #1f6fb2;
  font-weight: 600;
}
.muted {
  color: #7a8794;
}
</style>
