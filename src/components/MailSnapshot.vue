<script setup lang="ts">
import { computed } from 'vue'
import type { PlannedBlock } from '@/engine/types'
import { describePlacement, placementTag, FALLBACK_LABEL } from '@/engine/labels'

/**
 * 只读的邮件快照, 专供核对单导出使用 (无交互、无测量)。
 *
 * 这里刻意不用 scoped CSS: 导出时只会内联 src/styles/mailStyles.ts 里的
 * 全局 .mail-* 样式, 组件级样式不会进入下载的 HTML。所有只属于快照的
 * 布局 (行/间距/角标) 都写成内联样式, 保证导出文件和屏幕上一致。
 */
const props = defineProps<{
  blocks: PlannedBlock[]
}>()

const rows = computed(() => {
  const result: { key: string; blocks: PlannedBlock[]; side: boolean }[] = []
  for (const item of props.blocks) {
    if (item.placement.status === 'hidden') continue
    const row = result[result.length - 1]
    if (row && item.layoutHint === 'side-by-side' && row.blocks[0]?.topPx === item.topPx) {
      row.blocks.push(item)
      continue
    }
    result.push({
      key: `${item.block.id}-row`,
      blocks: [item],
      side: item.layoutHint === 'side-by-side',
    })
  }
  return result
})

const TAG_STYLE =
  'position:absolute;top:-9px;right:10px;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;' +
  'font-size:9px;line-height:16px;padding:0 5px;border-radius:4px;background:rgba(20,24,31,.78);' +
  'color:#fff;white-space:nowrap;letter-spacing:.02em'

const FALLBACK_STYLE =
  'position:absolute;bottom:-9px;left:10px;font-size:9px;line-height:16px;padding:0 5px;' +
  'border-radius:999px;background:#fbf5dc;color:#7a6a1f;border:1px solid #eadfb0;white-space:nowrap'

function fallbackText(item: PlannedBlock): string {
  const kinds = [...new Set(item.fallbacks.map((fallback) => FALLBACK_LABEL[fallback.kind]))]
  return `后备 · ${kinds.join(' / ')}`
}

function fallbackTitle(item: PlannedBlock): string {
  return item.fallbacks.map((fallback) => fallback.detail).join(' / ')
}
</script>

<template>
  <div style="display: flex; flex-direction: column; gap: 14px; padding: 16px 18px">
    <div
      v-for="row in rows"
      :key="row.key"
      :class="row.side ? 'mail-row' : undefined"
      :style="row.side ? undefined : 'display:block'"
    >
      <article
        v-for="item in row.blocks"
        :key="item.block.id"
        class="mail-block"
        :data-kind="item.block.kind"
        :style="{
          fontSize: `${item.baseFontPx}px`,
          color: item.textColor,
          background: item.background,
          ...(item.layoutHint === 'side-by-side'
            ? { flex: `0 0 ${item.widthPx}px`, width: `${item.widthPx}px` }
            : {}),
        }"
      >
        <span :style="TAG_STYLE" :title="describePlacement(item.placement)">
          {{ item.block.id }} · {{ placementTag(item.placement) }}
        </span>

        <template v-if="item.block.kind === 'header'">
          <div class="mail-header-sender">{{ item.block.sender }}</div>
          <div class="mail-header-meta">{{ item.block.meta }}</div>
        </template>

        <template v-else-if="item.block.kind === 'note' || item.block.kind === 'invite-card'">
          <div v-if="item.block.kind === 'note'" class="mail-eyebrow">{{ item.block.eyebrow }}</div>
          <h3 class="mail-title" :style="{ textAlign: item.block.align }">{{ item.block.title }}</h3>
          <p class="mail-text" :style="{ textAlign: item.block.align }">{{ item.block.body }}</p>
          <img
            v-if="item.imageMode === 'shown' && item.block.image"
            class="mail-image"
            :src="item.block.image.dataUri"
            :alt="item.block.imageAlt"
          />
          <div v-else-if="item.imageMode === 'alt'" class="mail-alt">{{ item.imageAlt }}</div>
        </template>

        <template v-else-if="item.block.kind === 'hero'">
          <img
            v-if="item.imageMode === 'shown'"
            class="mail-hero-image"
            :src="item.block.image.dataUri"
            :alt="item.block.imageAlt"
          />
          <div v-else-if="item.imageMode === 'alt'" class="mail-alt">{{ item.imageAlt }}</div>
          <div class="mail-caption">{{ item.block.caption }}</div>
        </template>

        <template v-else-if="item.block.kind === 'button'">
          <div class="mail-button-wrap" :style="{ textAlign: item.block.align }">
            <span
              class="mail-button"
              :style="{
                background: item.background,
                color: item.textColor,
                width: item.buttonWidthPx ? `${item.buttonWidthPx}px` : undefined,
              }"
            >{{ item.block.label }}</span>
          </div>
        </template>

        <template v-else-if="item.block.kind === 'footer'">
          <div class="mail-footer">
            <div v-for="(line, index) in item.block.lines" :key="index" class="mail-footer-line">
              {{ line }}
            </div>
          </div>
        </template>

        <span v-if="item.fallbacks.length > 0" :style="FALLBACK_STYLE" :title="fallbackTitle(item)">
          {{ fallbackText(item) }}
        </span>
      </article>
    </div>
    <p
      v-if="rows.length === 0"
      style="margin: 0; padding: 12px; text-align: center; font-size: 13px; opacity: 0.7"
    >
      当前规则下没有可展示的版块。
    </p>
  </div>
</template>
