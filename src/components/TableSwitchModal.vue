<script setup lang="ts">
import { ref, watch } from 'vue'
import {
  DIAL_META,
  formatStops,
  type DialType,
  type TableSwitchMapping,
} from '../lib/exposure'

const props = defineProps<{
  mapping: TableSwitchMapping
  toTableName: string
}>()

const emit = defineEmits<{
  (e: 'confirm', choices: Partial<Record<DialType, string>>): void
  (e: 'cancel'): void
}>()

const choices = ref<Partial<Record<DialType, string>>>({})

watch(
  () => props.mapping,
  (m) => {
    const init: Partial<Record<DialType, string>> = {}
    ;(Object.keys(m.mappings) as DialType[]).forEach((t) => {
      if (!m.mappings[t].exact) init[t] = m.mappings[t].candidates[0].id
    })
    choices.value = init
  },
  { immediate: true },
)
</script>

<template>
  <div class="switch-modal-mask" @click.self="emit('cancel')">
    <div class="switch-modal">
      <h3>切换到「{{ toTableName }}」——确认就近档位</h3>
      <p style="color: var(--muted); font-size: 12px; margin: 0 0 12px">
        新表缺少的旧值无法直接保留，请在每个缺失项里选一个就近位置；标注的档差是相对旧值的曝光变化。
      </p>

      <div
        v-for="t in ['shutter', 'aperture', 'iso'] as DialType[]"
        :key="t"
        class="switch-row"
        :class="{ missing: !mapping.mappings[t].exact }"
      >
        <div style="display: flex; justify-content: space-between; font-size: 13px">
          <b>{{ DIAL_META[t].name }}</b>
          <span v-if="mapping.mappings[t].exact" style="color: var(--good)">✓ 新表保留，无需改动</span>
          <span v-else style="color: var(--warn)">旧值 {{ mapping.mappings[t].oldLabel }} 在新表缺失</span>
        </div>
        <div v-if="!mapping.mappings[t].exact" class="switch-candidates">
          <button
            v-for="c in mapping.mappings[t].candidates"
            :key="c.id"
            class="cand-btn"
            :class="{ sel: choices[t] === c.id }"
            @click="choices[t] = c.id"
          >
            {{ c.label }}
            <small style="color: var(--muted)">（{{ formatStops(c.diffStops) }}）</small>
          </button>
        </div>
      </div>

      <div class="modal-foot">
        <button class="mini-btn" @click="emit('cancel')">取消</button>
        <button class="mini-btn primary" @click="emit('confirm', { ...choices })">确认换表</button>
      </div>
    </div>
  </div>
</template>
