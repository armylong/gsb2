<script setup lang="ts">
/**
 * FieldError —— 字段下方的错误文案（role=alert，错误出现时辅助技术会播报）。
 * 纯展示；是否显示由 hub 中该 fieldKey 的问题决定。
 */
import { computed } from 'vue'
import type { ErrorHub } from './ErrorHub'
import { fieldDomId } from './types'

const props = defineProps<{
  hub: ErrorHub
  fieldKey: string
}>()

const issues = computed(() => props.hub.fieldIssues(props.fieldKey))
const first = computed(() => issues.value[0] ?? null)
const errorId = computed(() => fieldDomId(props.fieldKey))
</script>

<template>
  <p v-if="first" :id="errorId" class="field-error" role="alert">
    <span class="field-error__icon" aria-hidden="true">!</span>
    <span>{{ first.message }}</span>
  </p>
</template>
