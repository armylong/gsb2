<script setup lang="ts">
import { onBeforeUnmount, onMounted } from 'vue'
import StagePanel from './components/StagePanel.vue'
import { useStageController } from './composables/useStage'
import { DEFAULT_CONFIG, REFERENCE_INITIAL, ALL_PRESETS, ALL_CONTROL_KEYS, type Preset } from './lib/presets'

const live = useStageController(DEFAULT_CONFIG)
const reference = useStageController(REFERENCE_INITIAL)

const ROADMAP = [
  { t: '三层结构真实画', d: '页面 > 卡片 > 内层，根字号 / 卡片字号 / 父框宽都可改' },
  { t: '四种写法 + 加减式', d: 'px / rem / em / % 与一层两项表达式，同值可对齐' },
  { t: '单位基准分清', d: 'em 用在字号看父级，用在留白看自己；改动后标出受影响项' },
  { t: '独立参照框', d: '并排保留改动前设定，两侧各自改宽度 / 根字号，缩放不动设定' },
  { t: '非法值与撤销', d: '错误标在输入旁且保留旧布局；一次多项修改可整条撤销' },
  { t: '双易错案例', d: '含两层字号套娃；说明数与浏览器实测 / 几何量逐项核对' },
]

/** 把案例 CSS 里的注释包成高亮 span（内容均为内置常量，无用户输入） */
function highlightCss(code: string): string {
  const escaped = code
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
  return escaped.replace(/(\/\*[\s\S]*?\*\/|\/\/[^\n]*)/g, '<span class="cmt">$1</span>')
}

function loadCase(controller: ReturnType<typeof useStageController>, p: Preset) {
  controller.replaceAll(p.config, `载入案例 ${p.code}「${p.name}」（含多项设定）`, [...ALL_CONTROL_KEYS])
}

function pinToReference() {
  reference.replaceAll({ ...live.config }, '📌 保留实验台当前设定到参照框', [...ALL_CONTROL_KEYS])
}

/** 全局 Ctrl/Cmd+Z 撤销实验台；焦点在输入框里时不抢占原生文本撤销 */
function onKeydown(e: KeyboardEvent) {
  const target = e.target as HTMLElement | null
  const typing =
    target &&
    (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)
  const mod = e.metaKey || e.ctrlKey
  if (!mod || typing) return
  if (e.key.toLowerCase() === 'z') {
    e.preventDefault()
    if (e.shiftKey) live.redo()
    else live.undo()
  } else if (e.key.toLowerCase() === 'y') {
    e.preventDefault()
    live.redo()
  }
}

onMounted(() => window.addEventListener('keydown', onKeydown))
onBeforeUnmount(() => window.removeEventListener('keydown', onKeydown))
</script>

<template>
  <div class="app">
    <header class="app-header">
      <div class="brand-row">
        <div class="brand-mark" aria-hidden="true">
          <svg viewBox="0 0 32 32" fill="none">
            <rect x="2" y="3" width="28" height="26" rx="4" stroke="currentColor" stroke-width="2" opacity="0.55" />
            <rect x="8" y="9" width="16" height="14" rx="2.5" stroke="currentColor" stroke-width="2" />
            <path d="M12 16h8M16 13v6" stroke="currentColor" stroke-width="2" stroke-linecap="round" />
          </svg>
        </div>
        <div>
          <h1>留白单位练习场 · 这 2 个单位到底算多宽</h1>
          <p class="subtitle">
            同一个「两边都写 2」，放进卡片后左右却不一样宽——因为
            <code>rem</code> 看根字号、字号上的 <code>em</code> 看父级字号、留白上的
            <code>em</code> 看元素自己的字号、<code>%</code> 留白看包含块宽度。
            本页用 Vue 3 + TypeScript 把三层盒子<b>真实画出来</b>（每个舞台是独立 iframe，由浏览器布局引擎量取），
            每条标线、每步解释都能和实测对照。
          </p>
        </div>
        <div class="header-meta">
          <span class="meta-chip"><span class="dot" style="background:#4f46e5" />Vue 3 + TypeScript</span>
          <span class="meta-chip"><span class="dot" style="background:#0d9488" />独立 iframe 实测</span>
          <span class="meta-chip"><span class="dot" style="background:#ea580c" />px / rem / em / % / calc</span>
        </div>
      </div>

      <div class="roadmap">
        <div v-for="(r, i) in ROADMAP" :key="i" class="roadmap-item">
          <b>{{ i + 1 }}</b>
          <div><span>{{ r.t }}</span>{{ r.d }}</div>
        </div>
      </div>
    </header>

    <main class="main-grid">
      <StagePanel
        mode="live"
        title="实验台"
        subtitle="随便改：输入非法写法不会生效；Ctrl/⌘+Z 可撤销上一次（含一次载入多项）的修改"
        :controller="live"
        :reset-config="DEFAULT_CONFIG"
      />
      <StagePanel
        mode="reference"
        title="参照框"
        subtitle="与实验台完全独立：可保留改动前设定，两侧各自改窗口宽度 / 根字号；缩放面板只是显示变换"
        :controller="reference"
        :reset-config="REFERENCE_INITIAL"
        @pin="pinToReference"
      />
    </main>

    <section class="cases-section" data-testid="cases-section">
      <div class="cases-head">
        <h2>内置易错样式 · 两种算反现场</h2>
        <p>同页展示，可一键载入任一侧；载入后看解释里的推算与下方「说明数 vs 浏览器实测量」核对表</p>
      </div>

      <div class="cases-grid">
        <article
          v-for="p in ALL_PRESETS"
          :key="p.id"
          class="case-card"
          :class="`case-${p.id.replace('preset-', '').replace('align-start', 'align')}`"
          :data-testid="`case-card-${p.id}`"
        >
          <div class="case-top">
            <span class="case-badge">{{ p.code }}</span>
            <h3>{{ p.name }}</h3>
            <p class="case-trap">{{ p.trap }}</p>
          </div>
          <div class="case-body">
            <pre class="code-block" v-html="highlightCss(p.cssSnippet)"></pre>
            <ul class="expect-list">
              <li v-for="(line, i) in p.expectation" :key="i">{{ line }}</li>
            </ul>
          </div>
          <div class="case-actions">
            <button
              class="case-load-btn"
              type="button"
              :data-testid="`case-load-live-${p.id}`"
              @click="loadCase(live, p)"
            >
              载入到实验台
            </button>
            <button
              class="case-load-btn secondary"
              type="button"
              :data-testid="`case-load-ref-${p.id}`"
              @click="loadCase(reference, p)"
            >
              载入到参照框
            </button>
          </div>
        </article>
      </div>
    </section>

    <footer class="app-footer">
      <p>
        使用方式：<code>npm install</code> 后 <code>npm run dev</code> 打开本地地址；
        <code>npm run build</code> 做类型检查与生产构建；<code>npm run verify:browser</code>
        会用无头浏览器自动核对两个案例在真实布局中的 computed padding / font-size。
      </p>
      <p>
        测量口径：舞台内脚本回传 <code>getComputedStyle</code> 的计算值与
        <code>getBoundingClientRect</code> 几何值；解释面板的「说明计算」是本页解析表达式后、
        用同一批实测基准展开的结果，三者偏差超过 0.6px（几何量 1.5px）即标红。
        两个舞台各自运行在独立 srcdoc iframe 中，因此两侧的根字号（rem 基准）互不影响。
      </p>
    </footer>
  </div>
</template>
