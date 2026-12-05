<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { LayerId, StageConfig, StageMetrics } from '../types'
import { buildStageDoc } from '../iframe/stageDoc'
import { exprToCss } from '../lib/expr'
import { FRAME } from '../lib/layout'
import DimensionOverlay from './DimensionOverlay.vue'

const props = defineProps<{
  stageId: string
  config: StageConfig
  selected: LayerId
}>()

const emit = defineEmits<{
  (e: 'metrics', metrics: StageMetrics): void
  (e: 'select', layer: LayerId): void
}>()

const MESSAGE_SOURCE = 'gsb-spacing-stage'

const iframeRef = ref<HTMLIFrameElement | null>(null)
const viewportRef = ref<HTMLDivElement | null>(null)
const metrics = ref<StageMetrics | null>(null)
const zoom = ref(1)

const docHtml = buildStageDoc(props.stageId)

const viewW = computed(() => Math.round(props.config.pageWidth))
const iframeH = computed(() => Math.ceil(metrics.value?.docHeight ?? 460))
const viewH = computed(() => iframeH.value + FRAME.gutterTop + FRAME.gutterBottom)

/** 发给 iframe 的应用载荷；表达式编译成浏览器可直接接受的 CSS */
const payload = computed(() => {
  const cssOf = (text: string) => {
    try {
      return exprToCss(text)
    } catch {
      // 配置里理论上都是合法值；万一非法，退回原文，浏览器会忽略非法声明并保留旧布局
      return text
    }
  }
  return {
    rootFontSize: props.config.rootFontSize,
    pageWidth: props.config.pageWidth,
    cardCss: cssOf(props.config.cardFont),
    cardText: props.config.cardFont,
    innerFontCss: cssOf(props.config.innerFont),
    padLeftCss: cssOf(props.config.padLeft),
    padRightCss: cssOf(props.config.padRight),
  }
})

function postToFrame(message: Record<string, unknown>) {
  const win = iframeRef.value?.contentWindow
  if (!win) return
  win.postMessage({ source: MESSAGE_SOURCE, stageId: props.stageId, ...message }, '*')
}

function sendApply() {
  postToFrame({ type: 'apply', payload: payload.value })
}

function remeasure() {
  postToFrame({ type: 'measure' })
}

function onIframeLoad() {
  sendApply()
  // 某些情况下 load 早于监听器注册，延迟再发一次
  setTimeout(sendApply, 60)
}

function onWindowMessage(e: MessageEvent) {
  const d = e.data as
    | { source?: string; stageId?: string; type?: string; data?: unknown }
    | null
  if (!d || d.source !== MESSAGE_SOURCE || d.stageId !== props.stageId) return
  if (d.type === 'metrics') {
    metrics.value = d.data as StageMetrics
    emit('metrics', metrics.value)
  } else if (d.type === 'select') {
    const layer = (d.data as { layer?: LayerId })?.layer
    if (layer === 'page' || layer === 'card' || layer === 'inner') emit('select', layer)
  } else if (d.type === 'ready') {
    sendApply()
  }
}

function fitWidth() {
  const vp = viewportRef.value
  if (!vp) return
  const available = vp.clientWidth - 6
  const z = Math.min(1.25, Math.max(0.4, available / viewW.value))
  zoom.value = Math.round(z * 100) / 100
}

function resetZoom() {
  zoom.value = 1
}

onMounted(() => {
  window.addEventListener('message', onWindowMessage)
  nextTick(() => {
    fitWidth()
    // 字体/布局稳定后再适配一次
    setTimeout(fitWidth, 250)
  })
})

onBeforeUnmount(() => {
  window.removeEventListener('message', onWindowMessage)
})

// 配置变化 → 下发新设定（缩放是纯显示变换，不参与这里）
watch(payload, () => sendApply())
</script>

<template>
  <div class="canvas-block">
    <div class="canvas-toolbar">
      <div class="zoom-group">
        <span>显示缩放</span>
        <input
          v-model.number="zoom"
          type="range"
          min="0.4"
          max="1.6"
          step="0.05"
          aria-label="画布显示缩放"
          data-testid="zoom-range"
        />
        <span class="zoom-value" data-testid="zoom-value">{{ Math.round(zoom * 100) }}%</span>
        <button class="icon-btn" type="button" data-testid="zoom-fit" @click="fitWidth">适应宽度</button>
        <button class="icon-btn" type="button" data-testid="zoom-reset" @click="resetZoom">100%</button>
      </div>
      <div class="toolbar-spacer" />
      <span class="canvas-hint">缩放只改变显示，不改任何设定与实测像素</span>
      <button class="icon-btn" type="button" data-testid="remeasure" @click="remeasure">重新量取</button>
    </div>

    <div ref="viewportRef" class="canvas-viewport" data-testid="canvas-viewport">
      <div
        class="canvas-sizer"
        :style="{ width: `${viewW * zoom}px`, height: `${viewH * zoom}px` }"
      >
        <div
          class="canvas-surface"
          :style="{
            width: `${viewW}px`,
            height: `${viewH}px`,
            transform: `scale(${zoom})`,
          }"
        >
          <iframe
            ref="iframeRef"
            class="stage-iframe"
            :srcdoc="docHtml"
            :title="`${stageId} 真实布局舞台`"
            :data-testid="`stage-iframe-${stageId}`"
            :data-stage-id="stageId"
            :style="{
              width: `${viewW}px`,
              height: `${iframeH}px`,
              top: `${FRAME.gutterTop}px`,
            }"
            @load="onIframeLoad"
          />
          <DimensionOverlay
            :stage-id="stageId"
            :metrics="metrics"
            :view-w="viewW"
            :view-h="viewH"
            :gutter-top="FRAME.gutterTop"
            :gutter-bottom="FRAME.gutterBottom"
            :selected="selected"
          />
        </div>
      </div>

      <div v-if="!metrics" class="canvas-loading" data-testid="canvas-loading">
        <span class="loading-spinner" />
        正在用浏览器真实布局绘制盒框并量取像素…
      </div>
    </div>
  </div>
</template>

<style scoped>
.canvas-block {
  border-top: 1px solid var(--border);
}

.canvas-loading {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 10px;
  font-size: 13px;
  font-weight: 600;
  color: var(--text-2);
  background: rgba(248, 250, 252, 0.82);
  z-index: 20;
  pointer-events: none;
}

.loading-spinner {
  width: 18px;
  height: 18px;
  border-radius: 50%;
  border: 2.5px solid var(--border-strong);
  border-top-color: var(--accent-live);
  animation: spin 0.8s linear infinite;
}

.mode-reference .loading-spinner {
  border-top-color: var(--accent-ref);
}

@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}
</style>
