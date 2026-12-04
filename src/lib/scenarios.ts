import type { Scenario } from '../types'

/**
 * 可重开的验收场景（代码内置，点击即载入）。
 * 每个场景都保存：切换边界、素材集、三个容器各自的独立宽度。
 */
export const SCENARIOS: Scenario[] = [
  {
    name: '① 边界刚好相等 · 验证 ≥ 命中',
    breakpoints: { b1: 420, b2: 640 },
    contentSet: 'normal',
    outerWidth: 520,
    innerWidth: 340,
    iframeWidth: 600,
    note: '载入后自动把 b₁ 吸附到外层卡片的实测内容宽度：内容宽度 == b₁ 时必须升档到“舒适”，验证边界按 ≥ 命中；内层仍在紧凑档。',
    snap: { boundary: 'b1', frame: 'outer' },
    expectations: { outer: 'comfy', inner: 'compact' },
  },
  {
    name: '② 内外容器反着落档',
    breakpoints: { b1: 420, b2: 640 },
    contentSet: 'normal',
    outerWidth: 780,
    innerWidth: 380,
    iframeWidth: 560,
    note: '外层容器在宽版档、内层嵌套容器在紧凑档，反着落档；对照组窗口落在中间的舒适档。三个实例三种宽度，各按各的查询源选档。',
    expectations: { outer: 'wide', inner: 'compact' },
  },
  {
    name: '③ 窗口很宽 · 侧栏很窄（复现事故）',
    breakpoints: { b1: 420, b2: 640 },
    contentSet: 'normal',
    outerWidth: 420,
    innerWidth: 320,
    iframeWidth: 1080,
    note: '浏览器窗口（对照组 iframe 宽 1080px）处于宽版档，但外层容器只有三百多像素：@media 卡片错用宽版排版，@container 卡片正确保持紧凑。这就是窄侧栏事故的最小复现。',
  },
  {
    name: '④ 大字长按钮素材 · 挤压巡检',
    breakpoints: { b1: 420, b2: 640 },
    contentSet: 'large',
    outerWidth: 780,
    innerWidth: 360,
    iframeWidth: 720,
    note: '切到大字号、长标题、长按钮素材。被挤掉的卡片会出现在下方检查区，点击检查行可定位闪烁；拖拽把手或输入数值切窄切宽时，焦点始终留在当前控件上。',
  },
]
