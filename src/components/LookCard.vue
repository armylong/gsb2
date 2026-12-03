<script setup lang="ts">
import { computed } from 'vue'
import type { LookItem, ResolvedLook } from '../engine/types'
import { SLOT_LABEL, SLOT_ORDER } from '../engine/wardrobe'

const props = defineProps<{
  look: ResolvedLook
  title: string
  caption?: string
  highlight?: string[]
  compact?: boolean
}>()

const emit = defineEmits<{ (e: 'hover', id: string | null): void }>()

const stacks = computed(() =>
  SLOT_ORDER.map((slot) => ({
    slot,
    label: SLOT_LABEL[slot],
    items: props.look.items.filter((it) => it.slot === slot),
  })).filter((s) => s.items.length),
)

function isHighlight(it: LookItem): boolean {
  return !!props.highlight?.includes(it.id)
}
</script>

<template>
  <div class="lookcard" :class="{ 'lookcard--compact': props.compact }">
    <div class="lookcard__head">
      <div>
        <span class="eyebrow">实际穿着</span>
        <h4>{{ props.title }}</h4>
      </div>
      <span class="chip chip--muted">{{ props.look.items.length }} 件</span>
    </div>
    <p v-if="props.caption" class="lookcard__caption">{{ props.caption }}</p>

    <div class="stack">
      <div v-for="stackSlot in stacks" :key="stackSlot.slot" class="stack__row">
        <span class="stack__label">{{ stackSlot.label }}</span>
        <div class="stack__items">
          <button
            v-for="(it, i) in stackSlot.items"
            :key="it.id"
            type="button"
            class="layer"
            :class="{ 'layer--hl': isHighlight(it), 'layer--sub': !!it.viaSub }"
            :style="{ '--layer-color': it.color, '--layer-depth': i }"
            @mouseenter="emit('hover', it.id)"
            @mouseleave="emit('hover', null)"
          >
            <span class="layer__bar" aria-hidden="true" />
            <span class="layer__name">{{ it.name }}</span>
            <span class="layer__meta">层{{ it.layer }}{{ it.locked ? ' · 锁' : '' }}</span>
            <span v-if="it.viaSub" class="layer__sub">替 {{ it.viaSub.name }}</span>
          </button>
        </div>
      </div>
    </div>

    <div v-if="props.look.invalidated.length" class="lookcard__notes">
      <span class="chip chip--gold" v-for="inv in props.look.invalidated" :key="inv.item.id">
        {{ inv.item.name }} 因「{{ inv.by.name }}」不再适用
      </span>
    </div>
    <div v-if="props.look.missingCompanions.length" class="lookcard__notes">
      <span class="chip chip--danger" v-for="m in props.look.missingCompanions" :key="m.item.id">
        缺 {{ m.item.name }}（{{ m.requiredBy.name }} 需要）
      </span>
    </div>
  </div>
</template>

<style scoped>
.lookcard {
  border: 1px solid var(--line-soft);
  border-radius: 11px;
  background: linear-gradient(180deg, #fffdf8, #faf6ec);
  padding: 13px 14px 14px;
  min-height: 180px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.lookcard--compact {
  min-height: 0;
  padding: 11px 12px;
}

.lookcard__head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
}

.lookcard__head h4 {
  font-size: 14.5px;
  margin-top: 3px;
}

.lookcard__caption {
  font-size: 12px;
  color: var(--ink-faint);
  line-height: 1.6;
  margin-top: -4px;
}

.stack {
  display: flex;
  flex-direction: column;
  gap: 7px;
}

.stack__row {
  display: grid;
  grid-template-columns: 44px 1fr;
  gap: 8px;
  align-items: center;
}

.stack__label {
  font-size: 11px;
  color: var(--ink-faint);
  letter-spacing: 0.06em;
}

.stack__items {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.layer {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  border: 1px solid var(--line-soft);
  border-radius: 7px;
  background: var(--card);
  padding: 4px 8px 4px 5px;
  font-size: 12.5px;
  transition: border-color 0.15s, box-shadow 0.15s;
}

.layer:hover {
  border-color: var(--ink-soft);
}

.layer__bar {
  width: 5px;
  height: 22px;
  border-radius: 3px;
  background: var(--layer-color);
  flex: none;
  box-shadow: inset 0 0 0 1px rgba(0, 0, 0, 0.12);
}

.layer__name {
  white-space: nowrap;
}

.layer__meta {
  font-size: 10.5px;
  color: var(--ink-faint);
}

.layer__sub {
  font-size: 10px;
  color: var(--teal);
  background: var(--teal-soft);
  border-radius: 999px;
  padding: 0 6px;
}

.layer--hl {
  border-color: var(--accent);
  box-shadow: 0 0 0 2px rgba(163, 58, 48, 0.16);
}

.layer--sub {
  background: #fbfdfc;
}

.lookcard__notes {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: auto;
}
</style>
