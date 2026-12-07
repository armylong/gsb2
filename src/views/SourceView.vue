<script setup lang="ts">
import Glyph from '../components/Glyph.vue'
import AcceptanceChecklist from '../components/AcceptanceChecklist.vue'
import { useMediaQuery } from '../composables/useMediaQuery'

const forcedColors = useMediaQuery('(forced-colors: active)')
const moreContrast = useMediaQuery('(prefers-contrast: more)')
const darkScheme = useMediaQuery('(prefers-color-scheme: dark)')

const CUE_TABLE = [
  {
    state: '勾选 / 开启 / 当前',
    color: '品牌蓝填充（对照栏为 Highlight）',
    shape: '旋钮右移 + 对勾；实心方块 + 对勾；清单左侧竖条 + 播放图形',
    text: '“已开启 / 已选 n 项 / 当前”文字标签与汇总',
    a11y: 'role="switch" aria-checked；checkbox checked；aria-current="true"',
  },
  {
    state: '不可用',
    color: '灰调令牌（对照栏为 GrayText / ButtonFace）',
    shape: '横杠 / 锁形图形；虚线“不可用”标签',
    text: '行内“不可用”标签 + 描述说明',
    a11y: '原生 disabled；cursor: not-allowed；不进入 Tab 序列',
  },
  {
    state: '键盘焦点',
    color: '焦点令牌（默认品牌蓝，同色演练下与状态色相同）',
    shape: '3px 外环 + 2px 偏移，落在控件轮廓之外；芯片用 :has(input:focus-visible)',
    text: '状态读数条“键盘焦点·在”',
    a11y: ':focus-visible 统一焦点样式；Tab / Shift+Tab 全可达',
  },
  {
    state: '光标划过',
    color: '悬停底色 / 边框加深',
    shape: '旋钮放大、芯片轻微上浮、pointer 光标',
    text: '状态读数条“悬停·在”',
    a11y: '不依赖 hover 传递关键信息（触屏/键盘不受影响）',
  },
  {
    state: '警告',
    color: '琥珀色警告令牌（高对比下退为系统文字色）',
    shape: '三角警告图形 + 感叹号；输入框警告边框',
    text: '“时长警告”标题 + 含数值的具体原因',
    a11y: 'role="status" aria-live="polite"；aria-describedby 关联',
  },
]

const MEASURED_ITEMS = [
  '每个探针的 getComputedStyle 实测值：background-color / color / border-color / fill / stroke / outline',
  '由实测 RGB 计算的 WCAG 对比度与等级（AAA / AA / AA 大字·UI / 不达标）',
  'matchMedia 实时状态：(forced-colors: active)、(prefers-contrast: more)、(prefers-color-scheme)',
  '控件真实 ARIA 状态与 DOM 结构（aria-checked / aria-current / disabled / role）',
  '两栏渲染的是同一套 Vue 组件与同一份 CSS 令牌，数值反映本运行页面的真实样式',
]

const DRILL_ITEMS = [
  '“状态同色预设”：通过 .drill-collision 令牌覆盖把多种状态色压成同一个 CanvasText / #111827，是人为故障条件',
  '“关闭图标填充”：通过 .drill-no-icon-fill 强制 SVG 实心形状 fill:none + stroke，模拟图标填充失效',
  '“边框套用系统色”：通过 .drill-system-borders 把边框令牌改为 CanvasText，模拟系统样式接管边框',
  '右侧“高对比对照栏”：页面主动用系统色关键字（Canvas/CanvasText/Highlight…）做的等价模拟，不是操作系统真实高对比',
  '剧本的“应用起点”与全部复位：只是把共享 store 恢复到约定组合，便于从头复现，不改变样式来源',
]

const HOW_TO = [
  {
    icon: 'contrast' as const,
    title: '方式 A · 页内对照栏（零设置，立刻可看）',
    lines: [
      '回到「对照验收台」，右栏始终是系统色映射的对照视觉；左栏操作后右栏同步，可直接并排核对。',
      '窄屏用顶部「普通视觉 / 高对比对照」切换器来回看同一个状态。',
    ],
  },
  {
    icon: 'code' as const,
    title: '方式 B · 浏览器 DevTools 强制高对比（验证真实媒体查询）',
    lines: [
      'Chrome / Edge 打开本页，按 F12（或右键 → 检查）。',
      '按 ⌘+Shift+P（macOS）/ Ctrl+Shift+P（Windows）打开命令菜单，输入 “forced-colors”，选择 “Emulate CSS forced-colors: active”。',
      '也可在 Rendering（渲染）面板找到 “Emulate CSS media feature forced-colors”。开启后整页按 @media (forced-colors: active) 切换，页头徽章会显示 forced-colors active。',
      '同理可模拟 “prefers-contrast: more”，焦点环与边框会加粗。',
    ],
  },
  {
    icon: 'eye' as const,
    title: '方式 C · 操作系统级高对比（最终用户真实路径）',
    lines: [
      'macOS：系统设置 → 辅助功能 → 显示 → 打开「增加对比度」（可配合「降低透明度」），然后刷新本页观察徽章与样式。',
      'Windows：设置 → 辅助功能 → 对比度主题，选择一个对比度主题；或按 左 Alt + 左 Shift + PrtScn 快速切换高对比。',
      '开启后本页会随系统设置变化：令牌切换为系统颜色、边框/焦点增强；关闭后恢复普通视觉。',
    ],
  },
]
</script>

<template>
  <div class="view-scroll source-view">
    <div class="view-inner">
      <section class="view-hero">
        <span class="view-hero-icon" aria-hidden="true"><Glyph name="book" :stroke-width="2.2" /></span>
        <div>
          <h2>浏览器对照方式 · 指标来源 · 状态判据总表</h2>
          <p>
            本页既能跟随浏览器 / 系统的高对比设置变化，也内置了可直接打开的对照栏与故障演练开关。
            下面说明每种对照怎么开、哪些数字是真实网页样式测出来的、哪些是验收演练注入的。
          </p>
        </div>
      </section>

      <!-- 实时环境 -->
      <section class="source-card env-card">
        <h3>当前浏览器环境（实时）</h3>
        <div class="env-grid">
          <div class="env-item" :class="{ 'env-item--on': forcedColors }">
            <span class="env-item-key">(forced-colors: active)</span>
            <strong>{{ forcedColors ? 'active · 页面正按系统高对比样式渲染' : 'off · 未强制高对比' }}</strong>
          </div>
          <div class="env-item" :class="{ 'env-item--on': moreContrast }">
            <span class="env-item-key">(prefers-contrast: more)</span>
            <strong>{{ moreContrast ? 'more · 增强对比' : 'default' }}</strong>
          </div>
          <div class="env-item">
            <span class="env-item-key">(prefers-color-scheme)</span>
            <strong>{{ darkScheme ? 'dark' : 'light' }}</strong>
          </div>
        </div>
        <p class="source-note">
          在 DevTools 或系统设置中切换后，这里与页头徽章会即时更新；若开启 forced-colors，
          左栏与顶栏也会走 <code>@media (forced-colors: active)</code> 的令牌映射，而不只是右栏的模拟。
        </p>
      </section>

      <!-- 三种对照方式 -->
      <section class="how-to-grid">
        <article v-for="h in HOW_TO" :key="h.title" class="source-card how-to-card">
          <h3><Glyph :name="h.icon" :stroke-width="2.3" class="block-icon" />{{ h.title }}</h3>
          <ul>
            <li v-for="(line, i) in h.lines" :key="i">{{ line }}</li>
          </ul>
        </article>
      </section>

      <!-- 指标来源 -->
      <section class="source-provenance-grid">
        <article class="source-card provenance-card provenance-card--measured">
          <h3><span class="provenance-dot provenance-dot--measured"></span>哪些指标来自实际网页样式</h3>
          <ul class="provenance-list">
            <li v-for="(item, i) in MEASURED_ITEMS" :key="i">{{ item }}</li>
          </ul>
          <p class="source-note">
            对应位置：每个栏位底部的「本栏实测指标」面板。它遍历带 <code>data-probe</code> 的真实元素，
            采集瞬间还会追加 document.activeElement 与 :hover 行。
          </p>
        </article>
        <article class="source-card provenance-card provenance-card--drill">
          <h3><span class="provenance-dot provenance-dot--drill"></span>哪些来自页面的演练开关</h3>
          <ul class="provenance-list">
            <li v-for="(item, i) in DRILL_ITEMS" :key="i">{{ item }}</li>
          </ul>
          <p class="source-note">
            演练控件固定在页头琥珀色工具条中，每条都标注了“故障注入”。验收报告引用数值时，
            应区分「默认样式实测」与「注入条件下实测」——后者同样是真实计算值，但触发条件是本页开关。
          </p>
        </article>
      </section>

      <!-- 状态判据总表 -->
      <section class="source-card cue-table-card">
        <h3>状态判据总表（颜色 / 图形轮廓 / 文字 / ARIA 四通道）</h3>
        <div class="cue-table-wrap">
          <table class="cue-table">
            <thead>
              <tr>
                <th>状态</th>
                <th>颜色通道</th>
                <th>图形 / 轮廓通道</th>
                <th>短文字通道</th>
                <th>语义 / 键盘通道</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="row in CUE_TABLE" :key="row.state">
                <th scope="row">{{ row.state }}</th>
                <td>{{ row.color }}</td>
                <td>{{ row.shape }}</td>
                <td>{{ row.text }}</td>
                <td><code>{{ row.a11y }}</code></td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>

      <AcceptanceChecklist />
    </div>
  </div>
</template>
