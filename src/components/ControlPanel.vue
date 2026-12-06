<script setup lang="ts">
import type { LabSettings } from '../lib/types'

const props = defineProps<{
  settings: LabSettings
  mainScroll: number
  previewScroll: number
}>()

const emit = defineEmits<{
  'update:settings': [patch: Partial<LabSettings>]
  reset: []
}>()

const widthPresets = [0, 320, 400, 480, 560, 680]

function setWidth(value: number) {
  emit('update:settings', { readerWidth: value === 0 ? null : value })
}

function toggle(key: 'guard' | 'introOpen') {
  emit('update:settings', { [key]: !props.settings[key] } as Partial<LabSettings>)
}

function slider(key: 'headL1' | 'headL2' | 'previewOffset', event: Event) {
  const value = Number((event.target as HTMLInputElement).value)
  emit('update:settings', { [key]: value })
}

function changeDoc(event: Event) {
  const value = (event.target as HTMLSelectElement).value as LabSettings['docId']
  emit('update:settings', { docId: value })
}

const widthLabel = () => (props.settings.readerWidth === null ? '跟随栏宽' : `${props.settings.readerWidth}px`)
</script>

<template>
  <section class="panel" aria-labelledby="controls-title">
    <header class="panel-head">
      <h2 id="controls-title">当场调节</h2>
      <button class="btn btn-quiet" type="button" @click="emit('reset')">重置全部</button>
    </header>

    <div class="control-group">
      <label class="control-label" for="doc-select">文档</label>
      <select id="doc-select" class="control-select" :value="settings.docId" @change="changeDoc">
        <option value="main">长说明（含四章）</option>
        <option value="short">短章（章节高度不足）</option>
      </select>
    </div>

    <div class="control-group">
      <label class="control-label" for="w1">标题高度 · 一级</label>
      <div class="control-row">
        <input id="w1" type="range" min="24" max="150" step="2" :value="settings.headL1" @input="slider('headL1', $event)" />
        <span class="control-value mono">{{ settings.headL1 }}px</span>
      </div>
      <p class="control-hint">作为最小高度施加；标题换行时实际高度会更大，面板读的是实际值。</p>
    </div>

    <div class="control-group">
      <label class="control-label" for="w2">标题高度 · 二级</label>
      <div class="control-row">
        <input id="w2" type="range" min="22" max="130" step="2" :value="settings.headL2" @input="slider('headL2', $event)" />
        <span class="control-value mono">{{ settings.headL2 }}px</span>
      </div>
      <p class="control-hint">二级标题按本章一级标题的实测高度向下让位。</p>
    </div>

    <div class="control-group">
      <label class="control-label" for="w3">容器宽度</label>
      <div class="control-row">
        <input
          id="w3"
          type="range"
          min="300"
          max="700"
          step="10"
          :value="settings.readerWidth ?? 0"
          @input="emit('update:settings', { readerWidth: Number(($event.target as HTMLInputElement).value) || null })"
        />
        <span class="control-value mono">{{ widthLabel() }}</span>
      </div>
      <div class="width-chips" role="group" aria-label="容器宽度预设">
        <button
          v-for="value in widthPresets"
          :key="value"
          type="button"
          class="chip"
          :class="{ 'is-on': (settings.readerWidth ?? 0) === value }"
          :aria-pressed="(settings.readerWidth ?? 0) === value"
          @click="setWidth(value)"
        >
          {{ value === 0 ? '跟随' : value }}
        </button>
      </div>
    </div>

    <div class="control-group">
      <label class="control-label" for="w4">预览滚动区位置</label>
      <div class="control-row">
        <input id="w4" type="range" min="0" max="520" step="10" :value="settings.previewOffset" @input="slider('previewOffset', $event)" />
        <span class="control-value mono">{{ settings.previewOffset }}px</span>
      </div>
      <p class="control-hint">把预览区往下挪；两个滚动区各自的滚动位置不受影响。</p>
    </div>

    <div class="control-group control-switches">
      <button type="button" class="switch" :aria-pressed="settings.guard" @click="toggle('guard')">
        <span class="switch-dot" :class="{ 'is-on': settings.guard }" aria-hidden="true" />
        叠层防遮挡阈值
        <span class="switch-state">{{ settings.guard ? '开' : '关' }}</span>
      </button>
      <button type="button" class="switch" :aria-pressed="settings.introOpen" @click="toggle('introOpen')">
        <span class="switch-dot" :class="{ 'is-on': settings.introOpen }" aria-hidden="true" />
        上方说明展开
        <span class="switch-state">{{ settings.introOpen ? '展开' : '收起' }}</span>
      </button>
    </div>

    <dl class="scroll-readout mono">
      <dt>正文 scrollTop</dt>
      <dd>{{ mainScroll }}</dd>
      <dt>预览 scrollTop</dt>
      <dd>{{ previewScroll }}</dd>
    </dl>
  </section>
</template>
