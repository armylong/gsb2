<script setup lang="ts">
/** 表单字段包装：统一 label / 必填标记 / 多行说明 / 错误文案与 aria 关联。 */
defineProps<{
  id: string
  label: string
  required?: boolean
  error?: string
  help?: string
}>()
</script>

<template>
  <div class="field" :class="{ 'field--error': Boolean(error) }">
    <label :for="id" class="field-label">
      {{ label }}
      <span v-if="required" class="field-req" aria-hidden="true">*</span>
      <span v-if="required" class="sr-only">（必填）</span>
    </label>
    <p v-if="help" :id="`${id}-help`" class="field-help">{{ help }}</p>
    <slot />
    <p v-if="error" :id="`${id}-error`" class="field-error" role="alert">
      <svg viewBox="0 0 24 24" width="13" height="13" aria-hidden="true">
        <circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="2" />
        <path d="M12 7.5v5m0 3v.2" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" />
      </svg>
      <span>{{ error }}</span>
    </p>
  </div>
</template>

<style scoped>
.field {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.field-label {
  font-size: 14px;
  font-weight: 600;
  color: #344054;
  line-height: 1.4;
}

.field-req {
  color: #d92d20;
  margin-left: 2px;
}

.field-help {
  margin: 0;
  font-size: 12.5px;
  line-height: 1.6;
  color: #667085;
}

.field-error {
  margin: 0;
  display: flex;
  align-items: flex-start;
  gap: 5px;
  font-size: 12.5px;
  line-height: 1.5;
  font-weight: 500;
  color: #d92d20;
}

.field-error svg {
  flex: none;
  margin-top: 2px;
}

.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
  white-space: nowrap;
  border: 0;
}
</style>
