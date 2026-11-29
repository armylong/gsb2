<script setup lang="ts">
import type { PlannedBlock } from '@/engine/types'
import { blockLabel, placementTag } from '@/engine/labels'

defineProps<{
  item: PlannedBlock
  selected: boolean
  windowId: 'A' | 'B'
}>()

const emit = defineEmits<{
  select: [blockId: string]
}>()
</script>

<template>
  <article
    class="mail-block"
    :class="{ 'is-selected': selected }"
    :data-block-id="item.block.id"
    :data-kind="item.block.kind"
    :data-status="item.placement.status"
    :style="{
      fontSize: `${item.baseFontPx}px`,
      color: item.textColor,
      background: item.background,
      ...(item.layoutHint === 'side-by-side'
        ? { flex: `0 0 ${item.widthPx}px`, width: `${item.widthPx}px` }
        : {}),
    }"
    tabindex="0"
    role="group"
    :aria-label="`${blockLabel(item.block)} (${placementTag(item.placement)})`"
    @click="emit('select', item.block.id)"
    @keydown.enter.prevent="emit('select', item.block.id)"
    @keydown.space.prevent="emit('select', item.block.id)"
  >
    <span v-if="selected" class="mail-badge">{{ windowId }} · {{ blockLabel(item.block) }}</span>
    <span
      v-if="item.placement.status === 'pushed'"
      class="mail-badge is-pushed"
      :title="item.placement.reason"
      style="right: auto; left: 6px"
    >下移</span>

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
        :width="item.block.image.width"
        :height="item.block.image.height"
        decoding="sync"
      />
      <div
        v-else-if="item.imageMode === 'alt'"
        class="mail-alt"
        data-measure="alt"
        :title="item.imageAlt"
      >{{ item.imageAlt }}</div>
    </template>

    <template v-else-if="item.block.kind === 'hero'">
      <img
        v-if="item.imageMode === 'shown'"
        class="mail-hero-image"
        :src="item.block.image.dataUri"
        :alt="item.block.imageAlt"
        :width="item.block.image.width"
        :height="item.block.image.height"
        decoding="sync"
      />
      <div v-else-if="item.imageMode === 'alt'" class="mail-alt" data-measure="alt">
        {{ item.imageAlt }}
      </div>
      <div class="mail-caption">{{ item.block.caption }}</div>
    </template>

    <template v-else-if="item.block.kind === 'button'">
      <div class="mail-button-wrap" :style="{ textAlign: item.block.align }">
        <a
          class="mail-button"
          :href="item.block.href"
          :style="{
            background: item.background,
            color: item.textColor,
            width: item.buttonWidthPx ? `${item.buttonWidthPx}px` : undefined,
          }"
          @click.prevent
        >
          <span data-measure="button-label">{{ item.block.label }}</span>
        </a>
      </div>
    </template>

    <template v-else-if="item.block.kind === 'footer'">
      <div class="mail-footer">
        <div v-for="(line, index) in item.block.lines" :key="index" class="mail-footer-line">
          {{ line }}
        </div>
      </div>
    </template>
  </article>
</template>
