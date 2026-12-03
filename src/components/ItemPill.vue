<script setup lang="ts">
import type { ItemDef, LookItem } from '../engine/types'
import { SLOT_LABEL, KIND_LABEL } from '../engine/wardrobe'

const props = defineProps<{
  item: ItemDef | LookItem
  showSlot?: boolean
  showLayer?: boolean
  muted?: boolean
  subOf?: string
}>()

const isLookItem = (it: ItemDef | LookItem): it is LookItem => 'originalId' in it
</script>

<template>
  <span class="itempill" :class="{ 'itempill--muted': props.muted }">
    <span class="swatch" :style="{ background: props.item.color }" aria-hidden="true" />
    <span class="itempill__name">{{ props.item.name }}</span>
    <span v-if="props.showSlot" class="itempill__meta">{{ SLOT_LABEL[props.item.slot] }}</span>
    <span v-if="props.showLayer" class="itempill__meta">层 {{ props.item.layer }}</span>
    <span v-if="props.subOf" class="itempill__sub">{{ props.subOf }}</span>
    <span v-else-if="isLookItem(props.item) && props.item.viaSub" class="itempill__sub">
      替 {{ props.item.viaSub.name }}
    </span>
    <span class="itempill__kind">{{ KIND_LABEL[props.item.kind] }}</span>
  </span>
</template>

<style scoped>
.itempill {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  padding: 5px 9px;
  border: 1px solid var(--line-soft);
  border-radius: 8px;
  background: var(--card);
  font-size: 13px;
  line-height: 1.5;
  min-width: 0;
}

.itempill--muted {
  opacity: 0.55;
}

.swatch {
  width: 13px;
  height: 13px;
  border-radius: 3px;
  border: 1px solid rgba(0, 0, 0, 0.16);
  flex: none;
}

.itempill__name {
  font-weight: 500;
  white-space: nowrap;
}

.itempill__meta {
  font-size: 11px;
  color: var(--ink-faint);
  letter-spacing: 0.04em;
}

.itempill__kind {
  font-size: 10.5px;
  color: var(--ink-faint);
  border-left: 1px solid var(--line-soft);
  padding-left: 7px;
}

.itempill__sub {
  font-size: 11px;
  color: var(--teal);
  background: var(--teal-soft);
  border-radius: 999px;
  padding: 1px 7px;
}
</style>
