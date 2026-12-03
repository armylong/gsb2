<script setup lang="ts">
import type { LayerConfig, LayerConfigs, LayerId, Preset, StopMode } from '../types'
import { LAYER_LABELS, LAYER_ORDER } from '../types'

const props = defineProps<{
  configs: LayerConfigs
  locked: boolean
  consumedByLayer: Record<LayerId, boolean>
  presets: Preset[]
  canPaste: boolean
}>()

const emit = defineEmits<{
  update: [layer: LayerId, patch: Partial<LayerConfig>]
  preset: [preset: Preset]
  copy: []
  paste: []
}>()

const stopModes: { value: StopMode; label: string }[] = [
  { value: 'none', label: '不拦截' },
  { value: 'stop', label: 'stopPropagation' },
  { value: 'immediate', label: 'stopImmediate' },
]
</script>

<template>
  <section class="config-panel" :class="{ 'is-locked': props.locked }">
    <header class="config-head">
      <h3>层处理配置</h3>
      <div class="config-actions">
        <button type="button" class="btn-mini" @click="emit('copy')" :disabled="props.locked">
          📋 复制配置
        </button>
        <button
          type="button"
          class="btn-mini"
          @click="emit('paste')"
          :disabled="!props.canPaste || props.locked"
          :title="props.canPaste ? '套用另一台复制的配置' : '请先在另一台点复制配置'"
        >
          📥 粘贴配置
        </button>
      </div>
    </header>

    <div class="preset-row">
      <span class="preset-label">快速预设：</span>
      <button
        v-for="p in props.presets"
        :key="p.id"
        type="button"
        class="btn-mini btn-preset"
        :disabled="props.locked"
        :title="p.description"
        @click="emit('preset', p)"
      >
        {{ p.name }}
      </button>
    </div>

    <div class="layer-table" role="table">
      <div class="layer-row layer-row-head" role="row">
        <span role="columnheader">层</span>
        <span role="columnheader" title="addEventListener 第三参 capture：捕获阶段先收到（外→里）">
          先收到后处理
        </span>
        <span role="columnheader" title="addEventListener 的 once：只收一次">只收一次</span>
        <span role="columnheader" title="preventDefault：取消默认动作">拦默认动作</span>
        <span role="columnheader">阻止继续传递</span>
      </div>

      <div
        v-for="layer in LAYER_ORDER"
        :key="layer"
        class="layer-row"
        role="row"
        :class="{ 'row-consumed': props.consumedByLayer[layer] }"
      >
        <span class="layer-name" role="rowheader">
          {{ LAYER_LABELS[layer] }}
          <em v-if="props.consumedByLayer[layer]" class="once-badge" title="once 监听已消耗，本节点上不会再触发">
            once 已耗尽
          </em>
        </span>
        <span role="cell">
          <input
            type="checkbox"
            :checked="props.configs[layer].capture"
            :disabled="props.locked"
            @change="emit('update', layer, { capture: ($event.target as HTMLInputElement).checked })"
          />
        </span>
        <span role="cell">
          <input
            type="checkbox"
            :checked="props.configs[layer].once"
            :disabled="props.locked"
            @change="emit('update', layer, { once: ($event.target as HTMLInputElement).checked })"
          />
        </span>
        <span role="cell">
          <input
            type="checkbox"
            :checked="props.configs[layer].preventDefault"
            :disabled="props.locked"
            @change="emit('update', layer, { preventDefault: ($event.target as HTMLInputElement).checked })"
          />
        </span>
        <span role="cell">
          <select
            :value="props.configs[layer].stop"
            :disabled="props.locked"
            @change="emit('update', layer, { stop: ($event.target as HTMLSelectElement).value as StopMode })"
          >
            <option v-for="m in stopModes" :key="m.value" :value="m.value">{{ m.label }}</option>
          </select>
        </span>
      </div>
    </div>
    <p v-if="props.locked" class="lock-hint">🔒 配置已定住：可重演、可记录，但不能修改（解锁后恢复）</p>
  </section>
</template>
