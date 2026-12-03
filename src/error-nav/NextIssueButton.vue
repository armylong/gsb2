<script setup lang="ts">
/**
 * NextIssueButton —— 紧贴在字段旁的「下一项问题」。
 *
 * 关键行为：显隐绑定 hub.activeFieldKey（最近定位到的字段）与游标是否还能
 * 向后，而不是绑定该字段当前是否仍有错误。所以用户在输入框里把错误改好、
 * 错误文案消失后，这个按钮仍在原位置，按一次 Tab + 回车即可跳到下一项；
 * 普通打字时焦点始终留在输入框，导航逻辑绝不会抢焦点。
 */
import { computed } from 'vue'
import type { ErrorHub } from './ErrorHub'

const props = defineProps<{
  hub: ErrorHub
  fieldKey: string
}>()

const visible = computed(
  () =>
    props.hub.activeFieldKey.value === props.fieldKey &&
    props.hub.canAdvanceActiveField.value,
)

async function goNext(): Promise<void> {
  await props.hub.goNextForField(props.fieldKey)
}
</script>

<template>
  <button v-if="visible" type="button" class="next-issue-btn" @click="goNext">
    修好了，去下一项 <span aria-hidden="true">→</span>
  </button>
</template>
