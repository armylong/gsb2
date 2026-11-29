<script setup lang="ts">
import { computed, ref } from 'vue'
import {
  editBase,
  editUsage,
  editing,
  editingRes,
  tokenDisplay,
} from '../store'
import { BASE_LABELS, USAGE_LABELS } from '../theme/presets'
import type { Mode } from '../theme/resolve'
import ValueEditor from './ValueEditor.vue'

const expanded = ref<string | null>(null)

const baseKeys = computed(() => Object.keys(editing.value.base))
const usageKeys = computed(() => Object.keys(editing.value.usage))
const allTokens = computed(() => [...Object.keys(editing.value.base), ...Object.keys(editing.value.usage)])

const modes: { mode: Mode; label: string }[] = [
  { mode: 'light', label: '普通' },
  { mode: 'dark', label: '暗色' },
]

function chip(token: string, mode: Mode) {
  return tokenDisplay(editingRes.value, mode, token)
}

/** 编辑中的解析错误：列出所有受影响的用途 */
const errors = computed(() => {
  const out: { mode: string; token: string; message: string }[] = []
  for (const { mode, label } of modes) {
    for (const [token, r] of editingRes.value[mode]) {
      if (r.error) out.push({ mode: label, token, message: r.error.message })
    }
  }
  return out
})

function chainText(token: string, mode: Mode): string {
  const r = editingRes.value[mode].get(token)
  if (!r) return ''
  const path = r.chain.map((s) => `${s.token}（${s.layer}）`).join(' → ')
  return r.error ? `${path} ✕ ${r.error.message}` : `${path} = ${r.css}`
}
</script>

<template>
  <div class="token-editor">
    <section>
      <h3>基础色</h3>
      <div v-for="key in baseKeys" :key="key" class="base-row">
        <span class="sw" :style="{ background: chip(key, 'light').css }" />
        <span class="name">{{ key }}<em>{{ BASE_LABELS[key] ?? '' }}</em></span>
        <input
          type="color"
          :value="chip(key, 'light').css"
          @input="editBase(key, ($event.target as HTMLInputElement).value)"
        />
        <input
          class="hex"
          type="text"
          :value="editing.base[key]"
          @change="editBase(key, ($event.target as HTMLInputElement).value)"
        />
      </div>
    </section>

    <section>
      <h3>用途色</h3>
      <div v-if="errors.length" class="error-box">
        <strong>引用问题（影响到的用途）：</strong>
        <div v-for="(e, i) in errors" :key="i" class="error-line">
          [{{ e.mode }}] {{ e.token }} — {{ e.message }}
        </div>
      </div>

      <div v-for="key in usageKeys" :key="key" class="usage-row">
        <button class="usage-head" @click="expanded = expanded === key ? null : key">
          <span class="caret">{{ expanded === key ? '▾' : '▸' }}</span>
          <span class="name">{{ key }}<em>{{ USAGE_LABELS[key] ?? '' }}</em></span>
          <span
            v-for="m in modes"
            :key="m.mode"
            class="sw"
            :class="{ stale: chip(key, m.mode).stale }"
            :style="{ background: chip(key, m.mode).css }"
            :title="`${m.label}：${chip(key, m.mode).stale ? '已过期（显示上次有效值）' : chip(key, m.mode).css}`"
          />
        </button>

        <div v-if="expanded === key" class="usage-detail">
          <div class="chain" v-for="m in modes" :key="m.mode">
            <b>{{ m.label }}</b>
            <span :class="{ 'chain-err': editingRes[m.mode].get(key)?.error }">
              {{ chainText(key, m.mode) }}
            </span>
          </div>
          <div class="layer-edit">
            <label>默认值</label>
            <ValueEditor
              :model-value="editing.usage[key]"
              :tokens="allTokens"
              @update:model-value="editUsage(key, 'default', $event)"
            />
          </div>
          <div class="layer-edit" v-for="m in modes" :key="m.mode">
            <label>{{ m.label }}覆盖</label>
            <ValueEditor
              :model-value="editing.overrides[m.mode][key] ?? null"
              allow-inherit
              :tokens="allTokens"
              @update:model-value="editUsage(key, m.mode, $event)"
            />
          </div>
        </div>
      </div>
    </section>
  </div>
</template>

<style scoped>
.token-editor h3 {
  font-size: 13px;
  margin: 14px 0 8px;
  color: #555;
}
.token-editor section:first-child h3 {
  margin-top: 0;
}
.base-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 4px 0;
}
.sw {
  width: 18px;
  height: 18px;
  border-radius: 5px;
  border: 1px solid rgba(0, 0, 0, 0.15);
  flex: none;
}
.sw.stale {
  outline: 2px dashed #d33;
  outline-offset: 1px;
}
.name {
  flex: 1;
  font-size: 13px;
  font-family: ui-monospace, monospace;
}
.name em {
  font-style: normal;
  color: #999;
  font-family: inherit;
  margin-left: 6px;
  font-size: 12px;
}
input[type='color'] {
  width: 28px;
  height: 24px;
  padding: 0;
  border: 1px solid #ccc;
  border-radius: 4px;
  background: none;
}
.hex {
  width: 130px;
  font-size: 12px;
  font-family: ui-monospace, monospace;
  padding: 3px 6px;
  border: 1px solid #ccc;
  border-radius: 4px;
}
.error-box {
  background: #fdecec;
  border: 1px solid #e5a3a3;
  border-radius: 6px;
  padding: 8px 10px;
  font-size: 12px;
  color: #a02020;
  margin-bottom: 8px;
}
.error-line {
  margin-top: 3px;
  font-family: ui-monospace, monospace;
}
.usage-row {
  border-top: 1px solid #eceef1;
}
.usage-head {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  padding: 6px 2px;
  background: none;
  border: none;
  cursor: pointer;
  text-align: left;
}
.caret {
  color: #999;
  width: 12px;
}
.usage-detail {
  padding: 6px 4px 10px 20px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.chain {
  font-size: 12px;
  font-family: ui-monospace, monospace;
  color: #555;
  display: flex;
  gap: 8px;
}
.chain b {
  flex: none;
  width: 32px;
}
.chain-err {
  color: #c02525;
}
.layer-edit {
  display: flex;
  align-items: center;
  gap: 8px;
}
.layer-edit label {
  width: 64px;
  flex: none;
  font-size: 12px;
  color: #777;
}
</style>
