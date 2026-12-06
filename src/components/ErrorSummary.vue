<script setup lang="ts">
import { computed } from 'vue'

/** 底部操作区 ↔ 错误摘要 切换时的错误列表。点击任意一条跳到对应字段。 */
export interface ErrorItem {
  key: string
  label: string
  message: string
}

const props = defineProps<{ items: ErrorItem[] }>()

const emit = defineEmits<{
  jump: [key: string]
  back: []
}>()

const firstKey = computed(() => props.items[0]?.key ?? '')
</script>

<template>
  <div class="error-summary" role="region" aria-label="错误摘要">
    <div class="error-summary__head">
      <strong>
        <svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true">
          <circle cx="12" cy="12" r="10" fill="currentColor" opacity="0.16" />
          <path d="M12 7v6m0 3v.2" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" />
        </svg>
        有 {{ items.length }} 处需要修改
      </strong>
      <button type="button" class="summary-back" @click="emit('back')">返回操作</button>
    </div>

    <ul class="error-summary__list">
      <li v-for="(item, index) in items" :key="item.key">
        <button
          type="button"
          class="error-item"
          :data-error-key="item.key"
          @click="emit('jump', item.key)"
        >
          <span class="error-item__index">{{ index + 1 }}</span>
          <span class="error-item__text">{{ item.label }}：{{ item.message }}</span>
          <span class="error-item__arrow" aria-hidden="true">→</span>
        </button>
      </li>
    </ul>

    <div class="error-summary__actions">
      <button
        type="button"
        class="btn btn--primary"
        data-testid="error-jump-first"
        @click="emit('jump', firstKey)"
      >
        定位第一处错误
      </button>
    </div>
  </div>
</template>

<style scoped>
.summary-back {
  flex: none;
  border: none;
  background: none;
  color: #2f6bff;
  font-size: 12.5px;
  font-weight: 700;
  cursor: pointer;
  padding: 4px 6px;
  border-radius: 8px;
}

.summary-back:hover {
  background: #eff4ff;
  text-decoration: underline;
}
</style>
