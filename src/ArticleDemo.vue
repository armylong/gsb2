<script setup lang="ts">
import { computed, ref } from 'vue'
import ExerciseEmbed from './components/ExerciseEmbed.vue'
import type { AdoptPayload, IgnorePayload, StatusPayload } from './embed-types'

interface LogEntry {
  id: number
  kind: 'adopt' | 'ignore' | 'status' | 'retry' | 'exit'
  text: string
}

type Which = 'answer' | 'quiz' | 'slow' | 'reload'

const SOURCES: Record<Which, { src: string; title: string }> = {
  answer: { src: '/exercises/answer.html', title: '阅读理解' },
  quiz: { src: '/exercises/quiz.html', title: '词汇快答' },
  slow: { src: '/exercises/slow.html', title: '迟迟未就绪' },
  reload: { src: '/exercises/reload.html', title: '就绪后重载' },
}

const embedA = ref<InstanceType<typeof ExerciseEmbed> | null>(null)
const embedB = ref<InstanceType<typeof ExerciseEmbed> | null>(null)
const embedC = ref<InstanceType<typeof ExerciseEmbed> | null>(null)
const embedD = ref<InstanceType<typeof ExerciseEmbed> | null>(null)

// A starts as the "answer grows" exercise, B as the "content shrinks" one.
const whichA = ref<Which>('answer')
const whichB = ref<Which>('quiz')
const whichC = ref<Which>('slow')
const whichD = ref<Which>('reload')
const whichTight = ref<Which>('answer')

const sourceA = computed(() => SOURCES[whichA.value])
const sourceB = computed(() => SOURCES[whichB.value])
const sourceC = computed(() => SOURCES[whichC.value])
const sourceD = computed(() => SOURCES[whichD.value])
const sourceTight = computed(() => SOURCES[whichTight.value])

let logSeq = 0
const log = ref<LogEntry[]>([])

function shortId(id: string): string {
  return id.length <= 16 ? id : `${id.slice(0, 11)}…`
}

function pushLog(kind: LogEntry['kind'], text: string): void {
  logSeq += 1
  log.value.push({ id: logSeq, kind, text })
  if (log.value.length > 120) log.value.splice(0, log.value.length - 120)
}

function onAdopt(name: string, payload: AdoptPayload): void {
  pushLog(
    'adopt',
    `${name} 采用「${payload.source.label}」实例 ${shortId(payload.source.instanceId)} 报的 ${payload.height}px`,
  )
}

function onIgnore(name: string, payload: IgnorePayload): void {
  pushLog(
    'ignore',
    `${name} 忽略实例 ${shortId(payload.instanceId)} 的 ${payload.height}px（${
      payload.reason === 'retired' ? '已退役' : '不属于本框'
    }）`,
  )
}

function onStatus(name: string, payload: StatusPayload): void {
  pushLog('status', `${name} 状态 → ${payload.phase}${payload.detail ? `（${payload.detail}）` : ''}`)
}

function onExit(name: string, payload: { direction: 'next' | 'prev' }): void {
  pushLog('exit', `${name} 请求离开练习（${payload.direction === 'next' ? '继续阅读' : '回到正文'}）`)
}

const passes = computed(() => log.value.filter((entry) => entry.kind !== 'status'))

function rotateA(): void {
  const order: Which[] = ['answer', 'quiz']
  whichA.value = order[(order.indexOf(whichA.value) + 1) % order.length]!
}
function rotateB(): void {
  const order: Which[] = ['quiz', 'answer']
  whichB.value = order[(order.indexOf(whichB.value) + 1) % order.length]!
}

// Demo for requirement 3: ask A's *current* exercise to post heights under
// somebody else's instance id. A must drop both.
function reportAsStale(): void {
  const ids = embedA.value?.getRetiredIds() ?? []
  const stale = ids[ids.length - 1]
  if (!stale) {
    pushLog('status', 'A 还没有退役实例可用来演示陈旧送高，先切换一次练习')
    return
  }
  embedA.value?.sendDebugReport(stale, 900)
  pushLog('status', `让 A 的当前页冒充已退役实例 ${shortId(stale)} 送 900px`)
}

function reportAsNeighbour(): void {
  const bId = embedB.value?.getInstanceId()
  if (!bId) {
    pushLog('status', 'B 尚未挂载实例，无法演示跨框冒名')
    return
  }
  embedA.value?.sendDebugReport(bId, 700)
  pushLog('status', `让 A 冒充 B 的当前实例 ${shortId(bId)} 送 700px（B 不应改变）`)
}

function retryC(): void {
  embedC.value?.retry()
  pushLog('retry', 'C 原位重试')
}
function retryD(): void {
  embedD.value?.retry()
  pushLog('retry', 'D 原位重载')
}

const latestAdoption = computed(() => {
  for (let i = log.value.length - 1; i >= 0; i -= 1) {
    const entry = log.value[i]
    if (entry?.kind === 'adopt') return entry.text
  }
  return '尚无送高被采用'
})
</script>

<template>
  <article class="article" id="article">
    <header>
      <h1>湿地为什么能像海绵一样工作</h1>
      <p class="dek">一篇带两道现场练习的示例文：容器按内容留高，两个练习各自独立。</p>
      <p class="byline">本地示例 · 不连接任何外部站点</p>
    </header>

    <p>
      雨季到来时，河道的水位会迅速上涨。但如果上游还留着完整的湿地，水流会先被草根、泥炭和浅水
      拦下，峰值被削平，下游城镇就有更多时间准备。等到旱季，湿地再把存下来的水一点点放出来。
    </p>
    <p>
      这也是为什么“填掉一块湿地、再盖一座公园”并不等价：公园可能很漂亮，却未必有调蓄洪水的结构。
      下面的第一道练习会要求你判断一段文字的主旨；展开答案后，练习会变长，而它后面的正文只会
      相应下移一次，不会出现框内、页面两层滚动。这个框的高度上限设得比较宽裕，展开答案加上
      示意图也不会封顶。
    </p>

    <ExerciseEmbed
      ref="embedA"
      :src="sourceA.src"
      :title="`练习 A · ${sourceA.title}`"
      :min-height="200"
      :max-height="1200"
      :placeholder-height="300"
      :settle-ms="160"
      :tolerance="2"
      :ready-timeout-ms="4000"
      debug
      @adopt="(payload: AdoptPayload) => onAdopt('A', payload)"
      @ignore="(payload) => onIgnore('A', payload)"
      @status="(payload) => onStatus('A', payload)"
      @exit="(payload) => onExit('A', payload)"
    />

    <p data-focus-stop tabindex="-1">
      传播学的角度也类似：信息不是从一个点直接打到另一个点，而是在沿途被反复吸收、改写、再释放。
      湿地是一种介质，文章也是。第二道练习测的是词义辨析；换一题之后内容会变短，容器应该跟着
      缩回去，而不是留下固定高度的一半空白。
    </p>

    <ExerciseEmbed
      ref="embedB"
      :src="sourceB.src"
      :title="`练习 B · ${sourceB.title}`"
      :min-height="170"
      :max-height="560"
      :placeholder-height="220"
      :settle-ms="160"
      :tolerance="2"
      :ready-timeout-ms="4000"
      debug
      @adopt="(payload: AdoptPayload) => onAdopt('B', payload)"
      @ignore="(payload) => onIgnore('B', payload)"
      @status="(payload) => onStatus('B', payload)"
      @exit="(payload) => onExit('B', payload)"
    />

    <p data-focus-stop tabindex="-1">
      再往下读。上面两个框的上下边界不同，A 的答案展开只改变 A，B 的换题只改变 B。你可以把窗口
      拖窄，让框内文字换行；也可以等 A 里“稍后插入示意图”把内容撑高。高度会在短暂稳定后一次性
      采用，而不是在窗口边缘来回抖动。
    </p>

    <section class="demo-controls" aria-labelledby="controls-title">
      <h3 id="controls-title">演示控制（本地，无外站）</h3>
      <div class="row">
        <button type="button" @click="rotateA">在原位切换练习 A：{{ sourceA.title }}</button>
        <button type="button" @click="rotateB">在原位切换练习 B：{{ sourceB.title }}</button>
      </div>
      <div class="row">
        <button type="button" @click="reportAsStale">让 A 用已退役的实例号补发 900px</button>
        <button type="button" @click="reportAsNeighbour">让 A 冒充 B 的实例号送 700px</button>
      </div>
      <div class="row">
        <button type="button" @click="retryC">重试“一直未就绪”的练习 C</button>
        <button type="button" @click="retryD">重载“就绪后重载”的练习 D</button>
      </div>
      <p class="hint">
        最近一次被采用的高度：<span data-testid="latest-adoption">{{ latestAdoption }}</span>
      </p>
      <p class="hint">下面只记录送高被采用或被忽略的事实；状态变化折叠在日志尾部。</p>
      <pre class="log" aria-live="polite" data-testid="event-log">{{ passes.map((entry) => entry.text).join('\n') || '（切换练习或展开答案后会显示记录）' }}</pre>
    </section>

    <h2>状态演示：一直未就绪，以及就绪后重载</h2>
    <p>
      有些练习页会画出内容，却永远不发送“就绪”；也有些会在就绪后自行重载。下面两个框分别模拟
      这两种情况。等待期间外层保留一块与内容相近的占位，正文位置不跳；状态卡片只覆盖出问题的
      那一个框，重试也在原位发生。
    </p>

    <ExerciseEmbed
      ref="embedC"
      :src="sourceC.src"
      :title="`练习 C · ${sourceC.title}`"
      :min-height="220"
      :max-height="600"
      :placeholder-height="280"
      :settle-ms="160"
      :tolerance="2"
      :ready-timeout-ms="2600"
      debug
      @adopt="(payload: AdoptPayload) => onAdopt('C', payload)"
      @ignore="(payload) => onIgnore('C', payload)"
      @status="(payload) => onStatus('C', payload)"
      @exit="(payload) => onExit('C', payload)"
    />

    <ExerciseEmbed
      ref="embedD"
      :src="sourceD.src"
      :title="`练习 D · ${sourceD.title}`"
      :min-height="200"
      :max-height="620"
      :placeholder-height="260"
      :settle-ms="160"
      :tolerance="2"
      :ready-timeout-ms="4000"
      debug
      @adopt="(payload: AdoptPayload) => onAdopt('D', payload)"
      @ignore="(payload) => onIgnore('D', payload)"
      @status="(payload) => onStatus('D', payload)"
      @exit="(payload) => onExit('D', payload)"
    />

    <h2>封顶演示：超过上限时只在本框内滚动</h2>
    <p>
      这一个框的 <code>max-height</code> 故意设得很小（360px）。展开答案后内容会明显超过上限：
      外层停在 360px，练习自己的滚动条可以一直拉到底，而页面整体只有一层滚动。页脚会显示原始
      内容高度与封顶值。
    </p>

    <ExerciseEmbed

      :src="sourceTight.src"
      :title="`练习 E · ${sourceTight.title}`"
      :min-height="180"
      :max-height="360"
      :placeholder-height="240"
      :settle-ms="120"
      :tolerance="2"
      :ready-timeout-ms="4000"
      debug
      @adopt="(payload: AdoptPayload) => onAdopt('E', payload)"
      @ignore="(payload) => onIgnore('E', payload)"
      @status="(payload) => onStatus('E', payload)"
      @exit="(payload) => onExit('E', payload)"
    />

    <p>
      以上所有练习页都是本项目自带的本地页面。想看两个不同初始高度的框在快速换内容、反复调宽度
      后是否仍然各自正常，可以打开
      <a href="/lab.html">本地对照实验页</a>；它同样不连接任何外部站点。
    </p>

    <p class="hint">
      键盘说明：按 <kbd>Tab</kbd> 进入练习的内容区，在练习内继续 <kbd>Tab</kbd> 操作答案按钮；
      按 <kbd>Esc</kbd> 或点击练习末尾的“继续阅读”会回到本篇正文的下一段。
    </p>
  </article>
</template>
