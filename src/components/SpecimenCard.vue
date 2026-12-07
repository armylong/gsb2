<script setup lang="ts">
import { computed } from 'vue'
import { catalogStore } from '../stores/catalog'
import type { Specimen } from '../core/catalog'

const props = defineProps<{
  item: Specimen
  page: number
  flash?: boolean
}>()

const store = catalogStore
const expanded = computed(() => store.state.expandedIds[props.item.id] === true)
const swatchStyle = computed(() => ({ '--hue': String(props.item.hue) }) as Record<string, string>)

/** 点击卡片主链接：在跳转前拍下返回锚点（以这条记录为准） */
function onCardClick(event: MouseEvent): void {
  const linkEl = event.currentTarget as HTMLElement
  const cardEl = linkEl.closest<HTMLElement>('[data-card-id]') ?? linkEl
  const top = cardEl.getBoundingClientRect().top
  store.captureAnchor(props.item, top, props.page)
}

function toggleExpand(event: MouseEvent): void {
  event.stopPropagation()
  store.toggleExpand(props.item.id)
}
</script>

<template>
  <article
    class="specimen-card"
    :class="{ 'is-anchor-target': flash }"
    :data-card-id="item.id"
    :data-testid="`card-${item.id}`"
    :style="swatchStyle"
  >
    <RouterLink
      class="card-main"
      :to="{ name: 'detail', params: { id: item.id } }"
      :data-testid="`card-link-${item.id}`"
      @click="onCardClick"
    >
      <span class="swatch" aria-hidden="true">{{ item.name.charAt(0) }}</span>
      <span class="card-body">
        <span class="card-head">
          <h3>{{ item.name }}</h3>
          <span class="card-code">{{ item.code }}</span>
          <span class="card-rarity">{{ item.rarity }}</span>
        </span>
        <span class="card-meta">{{ item.category }} · {{ item.era }} · {{ item.origin }}</span>
        <span class="card-summary">{{ item.summary }}</span>
        <span
          v-if="expanded"
          class="card-long"
          :data-testid="`long-${item.id}`"
        >{{ item.description }}</span>
        <span class="card-tags">
          <span v-for="tag in item.tags" :key="tag" class="tag">{{ tag }}</span>
        </span>
      </span>
    </RouterLink>
    <div class="card-foot">
      <button
        type="button"
        class="expand-btn"
        :aria-expanded="expanded"
        :data-testid="`expand-${item.id}`"
        @click="toggleExpand"
      >
        {{ expanded ? '收起长说明 ▲' : '展开长说明 ▼' }}
      </button>
      <span class="card-go-hint">点击卡片进入详情 →</span>
    </div>
  </article>
</template>
