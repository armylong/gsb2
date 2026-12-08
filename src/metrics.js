// 页面内测量：字体请求、文字出现时间、公告元素位移。
// 全部挂到 window.__noticeMetrics，供 scripts/measure.mjs 用真实 Chrome 抓取，
// 记录里都带能定位到公告元素的选择器。

const TRACKED = ['notice-title', 'notice-time', 'notice-body', 'notice-cta']

const state = {
  paints: [],
  fontRequests: [],
  fontSwaps: [],
  layoutShifts: [],
  marks: [],
  positions: Object.fromEntries(TRACKED.map((k) => [k, []])),
}

// 生成能定位到元素的选择器路径，如
// article.notice-card > h1.notice-title[data-metric="notice-title"]
function selectorFor(el) {
  if (!el || !el.tagName) return null
  const parts = []
  let node = el
  while (node && node.tagName && node.tagName.toLowerCase() !== 'html') {
    let part = node.tagName.toLowerCase()
    if (node.id) {
      part += `#${node.id}`
      parts.unshift(part)
      break
    }
    if (node.classList && node.classList.length) {
      part += '.' + [...node.classList].join('.')
    }
    const metric = node.getAttribute && node.getAttribute('data-metric')
    if (metric) part += `[data-metric="${metric}"]`
    parts.unshift(part)
    node = node.parentElement
  }
  return parts.join(' > ')
}

function recordPositions() {
  const t = Math.round(performance.now() * 10) / 10
  for (const key of TRACKED) {
    const el = document.querySelector(`[data-metric="${key}"]`)
    if (!el) continue
    const r = el.getBoundingClientRect()
    const y = Math.round(r.y * 10) / 10
    const height = Math.round(r.height * 10) / 10
    const arr = state.positions[key]
    const last = arr[arr.length - 1]
    // 只在位置或高度变化时记录，时间线更干净
    if (!last || last.y !== y || last.height !== height) {
      arr.push({ t, y, height })
    }
  }
  requestAnimationFrame(recordPositions)
}

export function startMetrics() {
  new PerformanceObserver((list) => {
    for (const e of list.getEntries()) {
      state.paints.push({ name: e.name, t: Math.round(e.startTime * 10) / 10 })
    }
  }).observe({ type: 'paint', buffered: true })

  new PerformanceObserver((list) => {
    for (const e of list.getEntries()) {
      if (e.name.includes('/fonts/') || e.name.includes('notice-')) {
        state.fontRequests.push({
          url: e.name,
          start: Math.round(e.startTime * 10) / 10,
          end: Math.round((e.startTime + e.duration) * 10) / 10,
          bytes: e.encodedBodySize,
        })
      }
    }
  }).observe({ type: 'resource', buffered: true })

  new PerformanceObserver((list) => {
    for (const e of list.getEntries()) {
      if (e.hadRecentInput) continue
      state.layoutShifts.push({
        t: Math.round(e.startTime * 10) / 10,
        value: Math.round(e.value * 10000) / 10000,
        sources: (e.sources || []).map((s) => ({
          selector: selectorFor(s.node),
          dy: Math.round((s.currentRect.y - s.previousRect.y) * 10) / 10,
        })),
      })
    }
  }).observe({ type: 'layout-shift', buffered: true })

  // 标题字体真正换上（可被页面使用）的时刻
  document.fonts.addEventListener('loadingdone', (e) => {
    for (const face of e.fontfaces || []) {
      state.fontSwaps.push({ family: face.family, t: Math.round(performance.now() * 10) / 10 })
    }
  })

  requestAnimationFrame(recordPositions)

  window.__noticeMetrics = {
    // 测量脚本在阶段边界打点，报告按阶段算位移（避免全程 max-min 互相掩盖）
    mark(name) {
      state.marks.push({ name, t: Math.round(performance.now() * 10) / 10 })
    },
    snapshot() {
      const positions = {}
      for (const [key, arr] of Object.entries(state.positions)) {
        const ys = arr.map((p) => p.y)
        positions[key] = {
          selector: selectorFor(document.querySelector(`[data-metric="${key}"]`)),
          maxShiftPx: ys.length > 1 ? Math.round((Math.max(...ys) - Math.min(...ys)) * 10) / 10 : 0,
          timeline: arr,
        }
      }
      const cls = state.layoutShifts.reduce((sum, s) => sum + s.value, 0)
      return JSON.parse(
        JSON.stringify({
          fix: document.documentElement.dataset.fix,
          locale: document.documentElement.dataset.locale,
          cls: Math.round(cls * 10000) / 10000,
          marks: state.marks,
          paints: state.paints,
          fontRequests: state.fontRequests,
          fontSwaps: state.fontSwaps,
          layoutShifts: state.layoutShifts,
          positions,
        })
      )
    },
  }
}
