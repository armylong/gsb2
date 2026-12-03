<script setup lang="ts">
import { computed } from 'vue'
import type { AddCheck, ItemDef, RemoveCheck, ResolvedLook } from '../engine/types'
import { KIND_LABEL, SLOT_LABEL, SLOT_ORDER } from '../engine/wardrobe'

const props = defineProps<{
  items: ItemDef[]
  look: ResolvedLook
  mode: 'add' | 'remove'
  checkItem?: string | null
  addCheck?: AddCheck | null
  removeCheck?: RemoveCheck | null
  subsMap?: Record<string, string>
  filtered?: string[]
}>()

const emit = defineEmits<{
  (e: 'pick', id: string): void
  (e: 'hover', id: string | null): void
}>()

const grouped = computed(() => {
  const list = props.filtered ? props.items.filter((it) => props.filtered!.includes(it.id)) : props.items
  return SLOT_ORDER.map((slot) => ({
    slot,
    label: SLOT_LABEL[slot],
    items: list.filter((it) => it.slot === slot),
  })).filter((g) => g.items.length)
})

function worn(id: string): boolean {
  return props.look.items.some((it) => it.id === id || it.originalId === id)
}

function statusOf(id: string): string {
  if (worn(id)) return 'worn'
  if (props.checkItem === id) {
    if (props.mode === 'remove') return props.removeCheck?.status ?? 'idle'
    return props.addCheck?.status ?? 'idle'
  }
  return 'idle'
}

function statusLabel(id: string): string | null {
  const s = statusOf(id)
  if (s === 'worn') return '已穿'
  if (s === 'ready') return '可加'
  if (s === 'blocked') return '受阻'
  if (s === 'missing-companion') return '缺搭配'
  if (s === 'removable') return '可取'
  return null
}
</script>

<template>
  <div class="wardrobe">
    <div v-for="group in grouped" :key="group.slot" class="wardrobe__group">
      <div class="wardrobe__slot">
        <span class="eyebrow">{{ group.label }}</span>
      </div>
      <ul class="wardrobe__list">
        <li v-for="it in group.items" :key="it.id">
          <button
            class="witem"
            :class="[
              `witem--${statusOf(it.id)}`,
              { 'witem--selected': props.checkItem === it.id },
            ]"
            type="button"
            @mouseenter="emit('hover', it.id)"
            @mouseleave="emit('hover', null)"
            @click="emit('pick', it.id)"
          >
            <span class="swatch" :style="{ background: it.color }" aria-hidden="true" />
            <span class="witem__name">{{ it.name }}</span>
            <span class="witem__facts">
              {{ KIND_LABEL[it.kind] }} · 层{{ it.layer }} · {{ it.cost }}步
            </span>
            <span v-if="statusLabel(it.id)" class="witem__status">{{ statusLabel(it.id) }}</span>
            <span v-if="props.subsMap?.[it.id]" class="witem__sub">本套已换替用品</span>
            <span v-if="it.locked" class="witem__lock" title="短换装里不可脱">锁</span>
          </button>
        </li>
      </ul>
    </div>
  </div>
</template>

<style scoped>
.wardrobe {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.wardrobe__group {
  display: grid;
  grid-template-columns: 52px 1fr;
  gap: 10px;
  align-items: start;
}

.wardrobe__slot {
  padding-top: 7px;
}

.wardrobe__list {
  display: flex;
  flex-wrap: wrap;
  gap: 7px;
}

.witem {
  position: relative;
  display: inline-grid;
  grid-template-columns: auto auto;
  grid-template-rows: auto auto;
  column-gap: 8px;
  align-items: center;
  text-align: left;
  border: 1px solid var(--line-soft);
  background: var(--card);
  border-radius: 9px;
  padding: 7px 11px 7px 9px;
  min-width: 128px;
  transition: border-color 0.15s, background 0.15s, transform 0.15s;
}

.witem:hover {
  border-color: var(--ink-soft);
  transform: translateY(-1px);
}

.witem .swatch {
  grid-row: 1 / 3;
}

.witem__name {
  font-size: 13px;
  font-weight: 500;
}

.witem__facts {
  font-size: 10.5px;
  color: var(--ink-faint);
  letter-spacing: 0.03em;
}

.witem--worn {
  background: #f3f1e8;
  border-color: #cdc4ae;
}

.witem--ready,
.witem--removable {
  border-color: var(--teal);
  background: var(--teal-soft);
}

.witem--blocked {
  border-color: #d2a49c;
  background: #f8e9e5;
}

.witem--missing-companion {
  border-color: #d8c290;
  background: var(--gold-soft);
}

.witem--selected {
  outline: 2px solid rgba(36, 32, 27, 0.55);
  outline-offset: 1px;
}

.witem__status {
  grid-column: 2;
  font-size: 9.5px;
  letter-spacing: 0.08em;
  border: 1px solid var(--line);
  border-radius: 999px;
  padding: 0 5px;
  color: var(--ink-soft);
  justify-self: start;
}

.witem--ready .witem__status,
.witem--removable .witem__status {
  border-color: var(--teal);
  color: var(--teal);
}

.witem--blocked .witem__status {
  border-color: var(--danger);
  color: var(--danger);
}

.witem--missing-companion .witem__status {
  border-color: var(--gold);
  color: #7c611f;
}

.witem__sub {
  grid-column: 2;
  font-size: 9.5px;
  color: var(--teal);
}

.witem__status + .witem__sub {
  display: none;
}

.witem__lock {
  position: absolute;
  bottom: 2px;
  right: 5px;
  font-size: 9px;
  color: var(--ink-faint);
  border: 1px solid var(--line);
  border-radius: 3px;
  padding: 0 3px;
  background: var(--paper);
}
</style>
