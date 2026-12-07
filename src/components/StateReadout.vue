<script setup lang="ts">
/**
 * 状态文字读数条：把逻辑值 / 可用性 / 键盘焦点 / 悬停四个维度写成文字芯片，
 * 让验收者在颜色被压平或色弱场景下仍能“读”出状态。
 * 仅供验收台视觉核对，对辅助技术隐藏（真实状态已由 ARIA 控件暴露）。
 */
import Glyph from './Glyph.vue'

defineProps<{
  valueText: string
  valueActive?: boolean
  disabled?: boolean
  focused?: boolean
  hovered?: boolean
}>()
</script>

<template>
  <div class="state-readout" aria-hidden="true">
    <span class="readout-title">状态读数</span>
    <span class="cue-chip" :class="{ 'cue-chip--on': valueActive }">
      <Glyph :name="valueActive ? 'check' : 'minus'" :stroke-width="3" class="cue-glyph" />
      值：{{ valueText }}
    </span>
    <span class="cue-chip" :class="{ 'cue-chip--warn': disabled }">
      <Glyph :name="disabled ? 'lock' : 'check'" :stroke-width="2.6" class="cue-glyph" />
      {{ disabled ? '不可用' : '可用' }}
    </span>
    <span class="cue-chip" :class="{ 'cue-chip--focus': focused }">
      <Glyph name="keyboard" :stroke-width="2.4" class="cue-glyph" />
      键盘焦点{{ focused ? '·在' : '·无' }}
    </span>
    <span class="cue-chip" :class="{ 'cue-chip--hover': hovered }">
      <Glyph name="eye" :stroke-width="2.4" class="cue-glyph" />
      悬停{{ hovered ? '·在' : '·无' }}
    </span>
  </div>
</template>
