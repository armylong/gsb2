<script setup lang="ts">
import { computed } from 'vue'
import type { SlotState } from '../stores/catalog'
import { catalogStore } from '../stores/catalog'
import SpecimenCard from './SpecimenCard.vue'

const props = defineProps<{
  page: number
  slot: SlotState
  flashId: string | null
}>()

const store = catalogStore
const skeletonCount = computed(() => Math.min(store.state.pageSize, 6))

function retry(): void {
  void store.loadPage(props.page, true)
}
</script>

<template>
  <section
    class="page-slot"
    :data-testid="`page-slot-${page}`"
    :data-page-status="slot.status"
    :aria-label="`第 ${page} 页`"
  >
    <!-- 加载中：骨架屏，高度与真实卡片接近，减少补页时的布局跳动 -->
    <template v-if="slot.status === 'loading' || slot.status === 'idle'">
      <div v-for="n in skeletonCount" :key="n" class="skeleton-card" aria-hidden="true">
        <div class="sk-block"></div>
        <div class="sk-body">
          <div class="sk-line w40"></div>
          <div class="sk-line w70"></div>
          <div class="sk-line w90"></div>
          <div class="sk-line w55"></div>
        </div>
      </div>
    </template>

    <!-- 本页失败：只给这一页一个独立重试入口，不影响其他页 -->
    <div v-else-if="slot.status === 'error'" class="page-error" :data-testid="`page-error-${page}`" role="alert">
      <strong>第 {{ page }} 页加载失败</strong>
      <p>{{ slot.error }}</p>
      <button type="button" class="btn btn-primary btn-small" :data-testid="`retry-page-${page}`" @click="retry">
        重试本页
      </button>
    </div>

    <!-- 成功：页内卡片按数据顺序渲染，key 为稳定记录 id，天然去重 -->
    <template v-else>
      <SpecimenCard
        v-for="item in slot.items"
        :key="item.id"
        :item="item"
        :page="page"
        :flash="flashId === item.id"
      />
    </template>
  </section>
</template>
