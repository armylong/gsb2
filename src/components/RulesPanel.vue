<script setup lang="ts">
import { computed } from 'vue'
import { THEME_LIST, widthPresetLabel } from '@/engine/themes'
import { ruleSummary } from '@/engine/labels'
import type { ReadingRules } from '@/engine/types'
import type { WindowConfig } from '@/state/workspace'
import { RULE_DOCS, BACKGROUND_SOURCE_LABEL, IMAGE_POLICY_LABEL } from '@/engine/labels'

const props = defineProps<{
  id: 'A' | 'B'
  config: WindowConfig
}>()

const emit = defineEmits<{
  'set-rule': [key: keyof ReadingRules, value: ReadingRules[keyof ReadingRules]]
  'set-theme': [theme: string]
}>()

const env = computed(() => props.config.env)
const rules = computed(() => env.value.rules)

const toggles: Array<{
  key: keyof ReadingRules
  label: string
  hint: string
  on: boolean
}> = [
  {
    key: 'trustOuterFontSize',
    label: '认外层字号',
    hint: '开启后外层声明的字号覆盖窗口字号',
    on: rules.value.trustOuterFontSize,
  },
  {
    key: 'stackColumnsOnNarrow',
    label: '窄栏堆叠双栏',
    hint: '放不下时第二栏下移, 关闭则保持并排',
    on: rules.value.stackColumnsOnNarrow,
  },
  {
    key: 'narrowMinFontScale',
    label: '16px 最低字号',
    hint: '窄栏下把正文抬到 16px',
    on: rules.value.narrowMinFontScale,
  },
  {
    key: 'showImageAltWhenHidden',
    label: '关图时显示替代文案',
    hint: '关闭后纯图片块会完全消失',
    on: rules.value.showImageAltWhenHidden,
  },
]
</script>

<template>
  <div class="rules-panel" :data-rules-window="id">
    <div class="rules-head">
      <h3>{{ id }} 窗规则</h3>
      <span class="rules-summary">{{ ruleSummary(rules) }}</span>
    </div>

    <div class="rules-row">
      <span class="rules-label">主题</span>
      <div class="chip-row">
        <button
          v-for="theme in THEME_LIST"
          :key="theme.key"
          type="button"
          class="chip"
          :class="{ active: env.theme === theme.key }"
          :title="theme.description"
          :aria-pressed="env.theme === theme.key"
          :data-theme="theme.key"
          @click="emit('set-theme', theme.key)"
        >{{ theme.label }}</button>
      </div>
    </div>

    <div class="rules-row">
      <span class="rules-label">图片</span>
      <div class="chip-row">
        <button
          v-for="policy in (['show', 'hide-active'] as const)"
          :key="policy"
          type="button"
          class="chip"
          :class="{ active: rules.images === policy }"
          :aria-pressed="rules.images === policy"
          :data-image-policy="policy"
          @click="emit('set-rule', 'images', policy)"
        >{{ IMAGE_POLICY_LABEL[policy] }}</button>
      </div>
    </div>

    <div class="rules-row">
      <span class="rules-label">背景色</span>
      <div class="chip-row">
        <button
          v-for="source in (['inline-first', 'inline-only', 'outer-only'] as const)"
          :key="source"
          type="button"
          class="chip"
          :class="{ active: rules.backgroundSource === source }"
          :aria-pressed="rules.backgroundSource === source"
          :data-bg-source="source"
          @click="emit('set-rule', 'backgroundSource', source)"
        >{{ BACKGROUND_SOURCE_LABEL[source] }}</button>
      </div>
    </div>

    <ul class="rules-toggles">
      <li v-for="toggle in toggles" :key="toggle.key">
        <button
          type="button"
          class="switch"
          role="switch"
          :aria-checked="toggle.on"
          :data-rule="toggle.key"
          @click="emit('set-rule', toggle.key, !toggle.on)"
        >
          <span class="switch-track" :class="{ on: toggle.on }" aria-hidden="true"></span>
          <span class="switch-text">
            <span class="switch-label">{{ toggle.label }}</span>
            <span class="switch-hint">{{ toggle.hint }}</span>
          </span>
        </button>
      </li>
    </ul>

    <div class="rules-conditions">
      <span>{{ widthPresetLabel(env.bodyWidthPx) }}</span>
      <span>{{ env.baseFontSizePx }}px</span>
      <span>{{ THEME_LIST.find((t) => t.key === env.theme)?.label }}</span>
    </div>

    <details class="rules-docs">
      <summary>规则说明</summary>
      <dl>
        <template v-for="doc in RULE_DOCS" :key="doc.key">
          <dt>{{ doc.title }}</dt>
          <dd>{{ doc.detail }}</dd>
        </template>
      </dl>
    </details>
  </div>
</template>

<style scoped>
.rules-panel {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 12px 14px;
  border: 1px solid var(--proof-border);
  border-radius: var(--proof-radius);
  background: var(--proof-surface);
}

.rules-head {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.rules-head h3 {
  margin: 0;
  font-size: 12.5px;
  font-weight: 700;
}

.rules-summary {
  font-size: 11px;
  color: var(--proof-text-muted);
  line-height: 1.5;
  word-break: break-word;
}

.rules-row {
  display: flex;
  align-items: flex-start;
  gap: 8px;
}

.rules-label {
  flex: 0 0 42px;
  font-size: 11px;
  color: var(--proof-text-muted);
  padding-top: 3px;
}

.chip-row {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
}

.chip {
  padding: 2px 9px;
  border-radius: 999px;
  border: 1px solid var(--proof-border-strong);
  background: var(--proof-surface);
  font-size: 11px;
  color: var(--proof-text-muted);
}

.chip.active {
  background: var(--proof-accent);
  border-color: var(--proof-accent);
  color: #fff;
}

.rules-toggles {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.switch {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  cursor: pointer;
  width: 100%;
  padding: 0;
  border: 0;
  background: transparent;
  text-align: left;
}

.switch-track {
  position: relative;
  flex: none;
  width: 30px;
  height: 17px;
  margin-top: 1px;
  border-radius: 999px;
  background: var(--proof-border-strong);
  transition: background 120ms ease;
}

.switch-track::after {
  content: '';
  position: absolute;
  top: 2px;
  left: 2px;
  width: 13px;
  height: 13px;
  border-radius: 50%;
  background: #fff;
  transition: transform 120ms ease;
}

.switch-track.on {
  background: var(--proof-accent);
}

.switch-track.on::after {
  transform: translateX(13px);
}

.switch:focus-visible .switch-track {
  outline: 2px solid var(--proof-accent);
  outline-offset: 2px;
}

.switch-text {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
}

.switch-label {
  font-size: 11.5px;
  font-weight: 600;
}

.switch-hint {
  font-size: 10.5px;
  color: var(--proof-text-muted);
  line-height: 1.4;
}

.rules-conditions {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 10px;
  font-size: 10.5px;
  color: var(--proof-text-muted);
  font-variant-numeric: tabular-nums;
  border-top: 1px dashed var(--proof-border);
  padding-top: 8px;
}

.rules-docs {
  font-size: 11px;
  color: var(--proof-text-muted);
}

.rules-docs summary {
  cursor: pointer;
  font-weight: 600;
  color: var(--proof-text);
}

.rules-docs dl {
  margin: 6px 0 0;
  display: grid;
  grid-template-columns: max-content 1fr;
  gap: 4px 8px;
}

.rules-docs dt {
  font-weight: 600;
  color: var(--proof-text);
}

.rules-docs dd {
  margin: 0;
  line-height: 1.5;
}
</style>
