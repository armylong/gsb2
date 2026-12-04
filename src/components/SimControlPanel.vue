<script setup lang="ts">
import { computed } from 'vue'
import type { FailureMode, SimConfig } from '../models'
import { useDrillStore } from '../stores/drill'

const store = useDrillStore()

const modeOptions: Array<{ value: FailureMode; label: string; desc: string }> = [
  { value: 'none', label: '全程顺利', desc: '不注入任何失败' },
  { value: 'chunk', label: '分片失败', desc: '在指定分片中断,可只重传该片' },
  { value: 'ackLost', label: '回执丢失(已收到)', desc: '文件已落库,最后回执丢了,对账能查到' },
  { value: 'ackLostGone', label: '回执丢失(没收到)', desc: '对账查无此文件,需从头重传' },
]

const cfg = computed(() => store.simConfig)

function patch(p: Partial<SimConfig>): void {
  store.updateSimConfig(p)
}
</script>

<template>
  <section class="panel">
    <div class="section-title">
      <h3>模拟传送控制台</h3>
      <span class="muted">改动只对之后新加入的任务生效</span>
    </div>

    <div class="grid" style="gap: 12px">
      <label class="field">
        每片耗时:{{ cfg.chunkMs }} ms
        <input
          type="range"
          min="60"
          max="1600"
          step="20"
          :value="cfg.chunkMs"
          @input="patch({ chunkMs: Number(($event.target as HTMLInputElement).value) })"
        />
      </label>

      <label class="field">
        分片总数
        <input
          type="range"
          min="2"
          max="12"
          :value="cfg.totalChunks"
          @input="patch({ totalChunks: Number(($event.target as HTMLInputElement).value) })"
        />
        <span class="muted mono">{{ cfg.totalChunks }} 片</span>
      </label>

      <div class="field">
        <span>失败位置 / 方式</span>
        <select :value="cfg.mode" @change="patch({ mode: ($event.target as HTMLSelectElement).value as FailureMode })">
          <option v-for="o in modeOptions" :key="o.value" :value="o.value">{{ o.label }}</option>
        </select>
        <span class="muted">{{ modeOptions.find((o) => o.value === cfg.mode)?.desc }}</span>
      </div>

      <label v-if="cfg.mode === 'chunk'" class="field">
        在第几片失败(0 起):{{ cfg.failChunk + 1 }}
        <input
          type="range"
          min="0"
          :max="Math.max(0, cfg.totalChunks - 1)"
          :value="Math.min(cfg.failChunk, cfg.totalChunks - 1)"
          @input="patch({ failChunk: Number(($event.target as HTMLInputElement).value) })"
        />
      </label>
    </div>

    <p class="toast-note" style="margin: 12px 0 0">
      提示:同一笔任务的分片失败只注入一次,点“重试”后从断点续传且不再失败。
    </p>
  </section>
</template>
