<script setup lang="ts">
import { computed, ref } from 'vue'
import ExerciseEmbed from './components/ExerciseEmbed.vue'
import type { StatusPayload } from './embed-types'

type Which = 'answer' | 'quiz' | 'slow' | 'reload'

const SOURCES: Record<Which, { src: string; title: string }> = {
  answer: { src: '/exercises/answer.html', title: '阅读理解' },
  quiz: { src: '/exercises/quiz.html', title: '词汇快答' },
  slow: { src: '/exercises/slow.html', title: '迟迟未就绪' },
  reload: { src: '/exercises/reload.html', title: '就绪后重载' },
}

const a = ref<InstanceType<typeof ExerciseEmbed> | null>(null)
const b = ref<InstanceType<typeof ExerciseEmbed> | null>(null)

const whichA = ref<Which>('answer')
const whichB = ref<Which>('quiz')
const sourceA = computed(() => SOURCES[whichA.value])
const sourceB = computed(() => SOURCES[whichB.value])

const widths = [880, 640, 460, 340, 460, 640, 820]
const widthIndex = ref(2)
const width = computed(() => widths[widthIndex.value]!)
const sweeping = ref(false)
const sweepCount = ref(0)
const flipWarning = ref(false)

let seq = 0
interface Entry {
  id: number
  text: string
}
const log = ref<Entry[]>([])
const adoptions = ref<{ id: number; frame: string }[]>([])
const maxAdoptionsPerSecond = ref(0)

function push(text: string): void {
  seq += 1
  log.value.push({ id: seq, text })
  if (log.value.length > 80) log.value.splice(0, log.value.length - 80)
}

function adopt(frame: 'A' | 'B', payload: { height: number; source: { label: string; instanceId: string } }): void {
  push(`${frame} 采用 ${payload.height}px（${payload.source.label}）`)
  adoptions.value.push({ id: seq, frame })
  if (adoptions.value.length > 100) adoptions.value.splice(0, adoptions.value.length - 100)
}

function status(frame: 'A' | 'B', payload: StatusPayload): void {
  push(`${frame} 状态 → ${payload.phase}`)
}

function swapBoth(): void {
  whichA.value = whichA.value === 'answer' ? 'quiz' : 'answer'
  whichB.value = whichB.value === 'quiz' ? 'answer' : 'quiz'
  push('同页两个框同时换内容')
}

function swapRapid(): void {
  let swaps = 0
  const timer = window.setInterval(() => {
    swaps += 1
    whichA.value = whichA.value === 'answer' ? 'quiz' : 'answer'
    if (swaps % 2 === 0) whichB.value = whichB.value === 'quiz' ? 'answer' : 'quiz'
    if (swaps >= 6) {
      window.clearInterval(timer)
      push('快速连换 6 次完成')
    }
  }, 120)
}

function stepWidth(delta: number): void {
  widthIndex.value = Math.min(widths.length - 1, Math.max(0, widthIndex.value + delta))
}

function runSweep(): void {
  if (sweeping.value) return
  sweeping.value = true
  sweepCount.value += 1
  flipWarning.value = false
  let direction = 1
  let cursor = widthIndex.value
  const startedAt = performance.now()
  const adoptionsAtStart = adoptions.value.length

  const timer = window.setInterval(() => {
    cursor += direction
    if (cursor >= widths.length - 1 || cursor <= 0) direction *= -1
    widthIndex.value = cursor
    if (performance.now() - startedAt > 2600) {
      window.clearInterval(timer)
      sweeping.value = false
      const adoptedCount = adoptions.value.length - adoptionsAtStart
      maxAdoptionsPerSecond.value = Math.max(maxAdoptionsPerSecond.value, adoptedCount)
      flipWarning.value = adoptedCount > 10
      push(`宽度扫动结束：两个框共采用 ${adoptedCount} 次高度`)
    }
  }, 90)
}

const tick = ref(0)

const summary = computed(() => {
  // `tick` is a dependency on purpose: the exposed getters are not reactive,
  // so the readout is nudged whenever an adoption happens.
  void tick.value
  const heightA = a.value?.getAdoptedHeight()
  const heightB = b.value?.getAdoptedHeight()
  const sameInstance = a.value?.getInstanceId() === b.value?.getInstanceId()
  return {
    heightA,
    heightB,
    sameInstance,
    distinct: typeof heightA === 'number' && typeof heightB === 'number' && heightA !== heightB,
  }
})

// Adoptions are also the natural moment to refresh the height readout.
function onAdopt(frame: 'A' | 'B', payload: { height: number; source: { label: string; instanceId: string } }): void {
  adopt(frame, payload)
  tick.value += 1
}
</script>

<template>
  <article class="article" id="lab">
    <header>
      <h1>本地对照实验：同页两个不同高度的框</h1>
      <p class="dek">
        不连接任何外部站点。快速换内容、来回调整宽度之后，两个框应当各自正常，互不影响。
      </p>
      <p class="byline"><a href="/">← 回到带练习的示例文章</a></p>
    </header>

    <section class="demo-controls">
      <div class="row">
        <button type="button" @click="swapBoth">同时换两个框的内容</button>
        <button type="button" @click="swapRapid">快速连换 6 次</button>
        <button type="button" @click="runSweep" :disabled="sweeping">
          {{ sweeping ? '正在扫动宽度…' : '自动扫动宽度（约 2.6 秒）' }}
        </button>
      </div>
      <div class="row">
        <label for="lab-width">框宽</label>
        <input
          id="lab-width"
          type="range"
          :min="0"
          :max="widths.length - 1"
          :value="widthIndex"
          @input="widthIndex = Number(($event.target as HTMLInputElement).value)"
        />
        <button type="button" @click="stepWidth(-1)">更窄</button>
        <button type="button" @click="stepWidth(1)">更宽</button>
        <span>{{ width }}px</span>
      </div>
      <p class="hint">
        扫动次数 {{ sweepCount }} · 单次扫动最多采用 {{ maxAdoptionsPerSecond }} 次 ·
        <span v-if="flipWarning" style="color: #b91c1c">采用次数偏多，检查抖动</span>
        <span v-else style="color: #15803d">未出现来回闪动</span>
      </p>
      <p class="hint">
        A 高度 {{ summary.heightA ?? '—' }}px · B 高度 {{ summary.heightB ?? '—' }}px ·
        实例互异：{{ summary.sameInstance ? '否（异常）' : '是' }}
      </p>
      <pre class="log" aria-live="polite">{{ log.map((e) => e.text).join('\n') || '（暂无记录）' }}</pre>
    </section>

    <p>
      下面两个框的初始高度不同：A 是带长答案的阅读题，B 是较短的词汇题。用上面的滑块在 340–880px
      之间来回拖，然后快速换内容。每个框只认自己 iframe 送来的高度，所以即使一边还在测量，另一边
      也不该被带着走。
    </p>

    <div :style="{ width: `${width}px`, maxWidth: '100%', margin: '0 auto' }">
      <ExerciseEmbed
        ref="a"
        :src="sourceA.src"
        :title="`对照 A · ${sourceA.title}`"
        :min-height="180"
        :max-height="720"
        :placeholder-height="260"
        debug
        @adopt="(payload) => onAdopt('A', payload)"
        @status="(payload) => status('A', payload)"
      />
      <ExerciseEmbed
        ref="b"
        :src="sourceB.src"
        :title="`对照 B · ${sourceB.title}`"
        :min-height="160"
        :max-height="520"
        :placeholder-height="220"
        debug
        @adopt="(payload) => onAdopt('B', payload)"
        @status="(payload) => status('B', payload)"
      />
    </div>

    <p>
      注意：把宽度拖到 340px 时，框内文字会大量换行，内容高度上升；两个框的上限不同（B 更早封顶）。
      封顶之后框内可以滚动到底，外层页面仍然只有一层滚动。
    </p>
  </article>
</template>
