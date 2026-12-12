// 导演联排视图入口。
// 核心不变量：
//  1) 数据按 场次+语言 懒加载，chunk 只在当前模式需要时请求；
//  2) 每次选择推进 viewSeq 纪元；迟到响应只写缓存，纪元过期绝不触发上屏渲染；
//  3) 复核位置只存 {sceneId,lang,lineId} 稳定身份，重开按身份恢复；
//  4) 任何异步提交前后用同一行 id 做滚动锚定补偿，残差可测（≤3px）。
import './rehearsal.css'
import { net, fetchChunkJSON } from '../shared/netlog.js'
import { loadReview, saveReview, clearReview } from '../shared/review.js'
import {
  READ_OFFSET,
  relativeTop,
  rowEl,
  compensateAfterRender,
  placeLineAt,
  visibleLineAtReference,
} from '../shared/anchor.js'

const PROGRAM_URL = '/data/program.json'
const chunkUrl = (sceneId, lang) => `/data/scenes/${sceneId}.${lang}.json`
const keyOf = (sceneId, lang) => `${sceneId}:${lang}`
const MODE_LANGS = { zh: ['zh'], en: ['en'], both: ['zh', 'en'] }
const LANG_LABEL = { zh: '中文', en: 'English' }

const $ = (sel, root = document) => root.querySelector(sel)
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)]
const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))

const els = {
  nav: $('#scene-nav'),
  title: $('#scene-title'),
  meta: $('#scene-meta'),
  chips: $('#chunk-chips'),
  readout: $('#current-readout'),
  scroller: $('#reader-scroll'),
  reader: $('#reader'),
  probeBody: $('#probe-body'),
  probeDock: $('#probe-dock'),
  probeToggle: $('#probe-toggle'),
  probeClose: $('#probe-close'),
  probeMask: $('#probe-mask'),
  badge: $('#scenario-badge'),
  brandSub: $('#r-brand-sub'),
  live: $('#live'),
}

const state = {
  program: null,
  scenes: new Map(),
  sceneId: null,
  mode: 'zh',
  chunks: new Map(), // key -> { status: 'loading'|'ready'|'error'|'missing', data, error, reqId }
  viewSeq: 0,
  anchorLineId: null,
  focusLang: 'zh',
  review: null,
  pendingPlace: null,
  metrics: { cls: 0, compensations: [] },
  scenario: null,
  pixelTrace: null,
}

let announceTimer = 0
function announce(msg) {
  clearTimeout(announceTimer)
  els.live.textContent = ''
  announceTimer = setTimeout(() => (els.live.textContent = msg), 30)
}

/* ============================== 数据加载（纪元守卫） ============================== */

async function loadProgram() {
  const res = await fetch(PROGRAM_URL, { cache: 'no-store', headers: { Accept: 'application/json' } })
  if (!res.ok) throw new Error(`节目单 HTTP ${res.status}`)
  const program = await res.json()
  if (!program || !Array.isArray(program.scenes) || !program.cue) throw new Error('节目单结构不完整')
  return program
}

function ensureChunk(sceneId, lang, seq) {
  const key = keyOf(sceneId, lang)
  const existing = state.chunks.get(key)
  if (existing?.status === 'ready') return Promise.resolve(existing)
  if (existing?.promise) return existing.promise

  const entry = { status: 'loading', data: null, error: null, reqId: null, promise: null }
  state.chunks.set(key, entry)

  const promise = (async () => {
    const reqId = `r${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`
    entry.reqId = reqId
    try {
      const { data } = await fetchChunkJSON(chunkUrl(sceneId, lang), { reqId })
      entry.data = data
      entry.status = 'ready'
      entry.error = null
    } catch (err) {
      entry.error = err
      entry.status = err?.status === 404 ? 'missing' : 'error'
    } finally {
      // 关键守卫：响应落地时，若用户已经切到场次/模式（纪元推进），
      // 数据只进缓存，绝不触发当前阅读区重渲染 —— 旧场次内容不可能上屏。
      const applied = seq === state.viewSeq
      net.update(reqId, { applied })
      renderNav()
      renderToolbar()
      if (applied) renderReader()
      renderProbe()
    }
    return entry
  })()
  entry.promise = promise
  renderNav()
  renderToolbar()
  renderProbe()
  return promise
}

async function openSelection({ sceneId, mode = 'zh', lineId = null, placeOffset = READ_OFFSET }) {
  if (!state.scenes.has(sceneId)) sceneId = state.program.cue.currentSceneId
  if (!MODE_LANGS[mode]) mode = 'zh'
  const seq = ++state.viewSeq

  state.sceneId = sceneId
  state.mode = mode
  state.focusLang = mode === 'en' ? 'en' : 'zh'
  state.anchorLineId = lineId || null
  state.pendingPlace = state.anchorLineId ? { lineId: state.anchorLineId, offset: placeOffset } : null

  syncURL()
  renderNav()
  renderToolbar()
  renderReader() // 立即用新选择重建阅读区：旧场次 DOM 同步移除，不保留旧内容
  scrollSpyUpdate(true)
  announce(`已展开场次 ${sceneId}，语言模式 ${mode}`)

  const langs = MODE_LANGS[mode]
  await Promise.all(langs.map((lang) => ensureChunk(sceneId, lang, seq)))
  renderProbe()
}

function selectScene(sceneId) {
  const pinnedHere = state.review?.sceneId === sceneId ? state.review.lineId : null
  return openSelection({ sceneId, mode: state.mode, lineId: pinnedHere, placeOffset: READ_OFFSET })
}

async function setMode(mode) {
  if (mode === state.mode || !MODE_LANGS[mode]) return
  // 记录切换前锚点行在滚动视口的偏移，新语言文本到位后回到同一阅读位置。
  let offset = READ_OFFSET
  const oldRow = rowEl(els.scroller, state.anchorLineId)
  const y = relativeTop(els.scroller, oldRow)
  if (y != null) offset = y
  await openSelection({ sceneId: state.sceneId, mode, lineId: state.anchorLineId, placeOffset: offset })
}

async function retryChunk(key) {
  const [sceneId, lang] = key.split(':')
  state.chunks.delete(key)
  announce(`重新请求 ${sceneId} / ${lang}`)
  const p = ensureChunk(sceneId, lang, state.viewSeq)
  renderReader() // 立即回到骨架/加载态，避免旧错误占位停留
  await p
}

/* ============================== 复核位置 ============================== */

function pinLine(lineId, langOverride) {
  if (!lineId) return state.review
  const lang = langOverride ?? (state.mode === 'en' ? 'en' : state.focusLang || 'zh')
  const review = saveReview({ sceneId: state.sceneId, lang, lineId })
  state.review = review
  renderReader()
  renderToolbar()
  renderProbe()
  announce(`已把复核位置记为 ${state.sceneId} / ${LANG_LABEL[lang]} / ${lineId}`)
  return review
}

function clearSavedReview() {
  clearReview()
  state.review = null
  renderReader()
  renderToolbar()
  renderProbe()
  announce('已清除保存的复核位置')
}

/* ============================== 渲染 ============================== */

function chunkDotClass(status, scene, lang) {
  if (status === 'loading') return 'st-loading'
  if (status === 'ready') return 'st-ready'
  if (status === 'error' || status === 'missing') return 'st-error'
  if (scene && !scene.langs.includes(lang)) return 'st-missing'
  return ''
}

function renderNav() {
  const p = state.program
  if (!p) return
  els.nav.innerHTML = p.scenes
    .map((s) => {
      const zh = state.chunks.get(keyOf(s.id, 'zh'))?.status
      const en = state.chunks.get(keyOf(s.id, 'en'))?.status
      const cur = s.id === state.sceneId
      const dot = (lang, st) =>
        `<span class="mini-lang ${chunkDotClass(st, s, lang)}" title="${esc(
          lang === 'zh' ? '中文' : '英文',
        )}：${st ?? (s.langs.includes(lang) ? '未展开' : '未到稿')}">${lang === 'zh' ? '中' : 'EN'}</span>`
      return `
        <button type="button" class="nav-scene" data-scene="${esc(s.id)}" aria-current="${cur}">
          <span class="nav-no">${String(s.order).padStart(2, '0')}</span>
          <span>
            <span class="nav-title">${esc(s.title)}</span>
            <span class="nav-time">${esc(s.time)}–${esc(s.end)} · ${s.lineCount} 行</span>
            <span class="nav-status">${dot('zh', zh)}${dot('en', en)}</span>
          </span>
        </button>`
    })
    .join('')
}

function renderToolbar() {
  const s = state.scenes.get(state.sceneId)
  if (s) {
    els.title.textContent = `${String(s.order).padStart(2, '0')} · ${s.title}`
    els.meta.textContent = `${s.titleEn} · ${s.time}–${s.end} · ${s.durationMin} 分钟 · ${s.lineCount} 条发言`
  }
  $$('.mode-switch button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.mode === state.mode)))

  const langs = MODE_LANGS[state.mode] ?? ['zh']
  els.chips.innerHTML = langs
    .map((lang) => {
      const e = state.chunks.get(keyOf(state.sceneId, lang))
      const st = e?.status ?? 'idle'
      const label = LANG_LABEL[lang]
      const statusText = { loading: '加载中…', ready: `已到 · ${e?.data?.lines?.length ?? 0} 行`, error: `失败${e?.error?.status ? ` HTTP ${e.error.status}` : ''}`, missing: '未到稿（404）', idle: '待加载' }[st]
      const retry = st === 'error' || st === 'missing' ? `<button type="button" data-retry="${keyOf(state.sceneId, lang)}">重试</button>` : ''
      return `<span class="chunk-chip ${st === 'idle' ? '' : `st-${st}`}"><span class="dot"></span>${label} · ${esc(statusText)}${retry}</span>`
    })
    .join('')

  const r = state.review
  els.readout.innerHTML = `当前可见行：<b data-probe="visible-line">${esc(state.anchorLineId ?? '—')}</b>${
    r ? `　<span class="pin-state">📌 复核 ${esc(r.sceneId)} / ${esc(LANG_LABEL[r.lang] ?? r.lang)} / ${esc(r.lineId)}</span>` : ''
  }`
}

function panelHTML(kind, { sceneId, lang, error } = {}) {
  if (kind === 'loading') {
    return `<div class="panel-state"><div class="spinner" aria-hidden="true"></div>
      <h3>正在取 ${esc(sceneId)} · ${esc(LANG_LABEL[lang] ?? lang)}注释</h3>
      <p>按场次与语言单独传输；等待期间前场提示和另一份语言仍可操作。</p></div>`
  }
  if (kind === 'missing') {
    return `<div class="panel-state missing"><h3>${esc(LANG_LABEL[lang] ?? lang)}注释尚未到达</h3>
      <p>服务器上没有 ${esc(`${sceneId}.${lang}.json`)}（404）。这通常意味着译稿还没送到；中文文本与前场提示不受影响。</p>
      <button type="button" class="btn btn-primary" data-retry="${keyOf(sceneId, lang)}">重新请求</button></div>`
  }
  return `<div class="panel-state error"><h3>${esc(LANG_LABEL[lang] ?? lang)}注释加载失败</h3>
    <p>${esc(error?.message ?? '网络或服务异常')}。可以重试，已到达的另一份语言文本仍可阅读。</p>
    <button type="button" class="btn btn-primary" data-retry="${keyOf(sceneId, lang)}">重试</button></div>`
}

function skeletonCells() {
  return `<div class="cell-skeleton" aria-hidden="true">
    <div class="sk-bar w90"></div><div class="sk-bar"></div><div class="sk-bar w70"></div><div class="sk-bar w50"></div>
  </div>`
}

function cellHTML(sceneId, lang, entry, line) {
  if (entry?.status === 'ready') {
    const text = entry.data.lines.find((l) => l.id === line.id)?.text ?? ''
    return `<section class="lang-cell" data-lang-cell="${lang}">
      <span class="lang-tag">${LANG_LABEL[lang] ?? lang}</span>
      <p class="line-text ${lang === 'en' ? 'lang-en' : ''}" data-line-text="${esc(line.id)}">${esc(text)}</p>
    </section>`
  }
  if (entry?.status === 'error' || entry?.status === 'missing') {
    return `<section class="lang-cell" data-lang-cell="${lang}">
      <span class="lang-tag">${LANG_LABEL[lang] ?? lang}</span>
      <div class="cell-unavailable ${entry.status === 'missing' ? 'missing' : ''}">
        ${entry.status === 'missing' ? '该语言注释尚未到达（404）' : `加载失败${entry.error?.status ? `（HTTP ${entry.error.status}）` : ''}，可用上方「重试」`}
      </div>
    </section>`
  }
  return `<section class="lang-cell" data-lang-cell="${lang}">
    <span class="lang-tag">${LANG_LABEL[lang] ?? lang}</span>${skeletonCells()}
  </section>`
}

function rowHTML(line, index, { both, entries }) {
  const pinned = state.review?.lineId === line.id && state.review?.sceneId === state.sceneId
  const current = state.anchorLineId === line.id
  const pinTitle = `把 ${line.id} 记为复核位置（当前语言：${state.mode === 'en' ? 'English' : '中文'}）`
  const body = both
    ? `<div class="lang-grid">${cellHTML(state.sceneId, 'zh', entries.zh, line)}${cellHTML(state.sceneId, 'en', entries.en, line)}</div>`
    : (() => {
        const lang = state.mode
        const entry = entries[lang]
        const text = entry?.data?.lines?.find((l) => l.id === line.id)?.text ?? line.text
        return `<p class="line-text ${lang === 'en' ? 'lang-en' : ''}" data-line-text="${esc(line.id)}">${esc(text)}</p>`
      })()
  return `
    <article class="line-row ${current ? 'is-current' : ''}" data-line-id="${esc(line.id)}" data-line-index="${index}"
      ${pinned ? 'data-pinned="true"' : ''} aria-current="${current}">
      <div class="line-gutter">
        <span class="line-no">${String(index + 1).padStart(2, '0')}</span>
        <button type="button" class="pin-btn" data-pin-line="${esc(line.id)}" aria-label="${esc(pinTitle)}" title="${esc(pinTitle)}">⚑</button>
      </div>
      <div class="line-content">
        <div class="line-speaker">${esc(line.speaker ?? '')}</div>
        ${body}
      </div>
    </article>`
}

// 重建阅读区；围绕锚点行做同步滚动补偿。返回补偿结果。
function renderReader() {
  const scroller = els.scroller
  const anchorId = state.anchorLineId
  const beforeY = anchorId != null ? relativeTop(scroller, rowEl(scroller, anchorId)) : null

  const { sceneId, mode } = state
  els.reader.dataset.readerScene = sceneId
  els.reader.dataset.readerMode = mode
  els.reader.dataset.currentLine = state.anchorLineId ?? ''

  const langs = MODE_LANGS[mode] ?? ['zh']
  const entries = {}
  for (const lang of langs) entries[lang] = state.chunks.get(keyOf(sceneId, lang))

  let html = ''
  if (mode === 'both') {
    const readyBase = entries.zh?.status === 'ready' ? entries.zh : entries.en?.status === 'ready' ? entries.en : null
    if (!readyBase) {
      const bad = entries.zh?.status === 'error' || entries.zh?.status === 'missing' ? ['zh', entries.zh]
        : entries.en?.status === 'error' || entries.en?.status === 'missing' ? ['en', entries.en] : null
      html = bad ? panelHTML(bad[1].status, { sceneId, lang: bad[0], error: bad[1].error })
        : panelHTML('loading', { sceneId, lang: 'zh/en' })
    } else {
      const baseData = readyBase.data
      html = baseData.lines.map((line, i) => rowHTML(line, i, { both: true, entries })).join('')
    }
  } else {
    const lang = langs[0]
    const entry = entries[lang]
    if (!entry || entry.status === 'loading') {
      html = panelHTML('loading', { sceneId, lang })
    } else if (entry.status === 'error') {
      html = panelHTML('error', { sceneId, lang, error: entry.error })
    } else if (entry.status === 'missing') {
      html = panelHTML('missing', { sceneId, lang })
    } else {
      html = entry.data.lines.map((line, i) => rowHTML(line, i, { both: false, entries })).join('')
    }
  }
  els.reader.innerHTML = html

  // 同步补偿：同一任务内改完 scrollTop 才会绘制，迟到内容不会造成可见跳动。
  let compensation = null
  if (anchorId != null && beforeY != null) {
    compensation = compensateAfterRender(scroller, anchorId, beforeY)
    if (compensation.residualPx != null) {
      state.metrics.compensations.push({
        at: new Date().toISOString(), sceneId, mode, lineId: anchorId, ...compensation,
      })
      if (state.metrics.compensations.length > 30) state.metrics.compensations.shift()
    }
  }

  // 一次性定位请求（重开恢复 / 语言切换到尚未缓存的语言）。
  if (state.pendingPlace) {
    const p = state.pendingPlace
    const target = rowEl(scroller, p.lineId)
    const hasText = target?.querySelector('[data-line-text]')
    if (target && hasText) {
      const placed = placeLineAt(scroller, p.lineId, p.offset)
      state.metrics.lastPlace = { at: new Date().toISOString(), ...p, ...(placed ?? {}) }
      state.pendingPlace = null
      if (anchorId === p.lineId) paintCurrentRow()
    }
  }

  // 首次渲染出文本行且尚无锚点时，按参考线自动确定“当前可见行”
  if (!state.anchorLineId || !rowEl(scroller, state.anchorLineId)) {
    const v = visibleLineAtReference(scroller, 150)
    if (v) state.anchorLineId = v.lineId
  }
  paintCurrentRow()
  updateCurrentReadout()
  updateProbeLive()
  return compensation
}

function paintCurrentRow() {
  $$('.line-row', els.reader).forEach((row) => {
    const cur = row.dataset.lineId === state.anchorLineId
    row.classList.toggle('is-current', cur)
    if (cur) row.setAttribute('aria-current', 'true')
    else row.removeAttribute('aria-current')
  })
}

function updateCurrentReadout() {
  const el = $('[data-probe="visible-line"]', els.readout)
  if (el) el.textContent = state.anchorLineId ?? '—'
  const r = state.review
  const pin = $('.pin-state', els.readout)
  if (pin) pin.remove()
  if (r) {
    const span = document.createElement('span')
    span.className = 'pin-state'
    span.textContent = `📌 复核 ${r.sceneId} / ${LANG_LABEL[r.lang] ?? r.lang} / ${r.lineId}`
    els.readout.appendChild(span)
  }
}

/* ---------------- 滚动spy：当前可见行（参考线 = 滚动视口顶下 150px） ---------------- */
let spyRaf = 0
function scrollSpyUpdate(force = false) {
  const v = visibleLineAtReference(els.scroller, 150)
  if (v && (force || v.lineId !== state.anchorLineId)) {
    state.anchorLineId = v.lineId
    paintCurrentRow()
    updateCurrentReadout()
  }
  updateProbeLive()
}
els.scroller.addEventListener('scroll', () => {
  if (spyRaf) return
  spyRaf = requestAnimationFrame(() => {
    spyRaf = 0
    scrollSpyUpdate()
  })
}, { passive: true })

/* ============================== 探针面板 ============================== */

function kvRow(k, v, cls = 'v') {
  return `<div><span class="k">${k}</span> <span class="${cls}">${v}</span></div>`
}

function renderProbe() {
  const r = state.review
  const stored = (() => {
    try { return localStorage.getItem('festival-rehearsal:review:v1') } catch { return null }
  })()
  const reqs = net.snapshot().slice(-40).reverse()
  els.probeBody.innerHTML = `
    <section class="probe-section" id="probe-review-sec">
      <h4>保存的复核位置（localStorage）</h4>
      <div class="probe-kv" id="probe-review">
        ${r
          ? kvRow('scene', esc(r.sceneId)) + kvRow('lang', esc(r.lang)) + kvRow('line', esc(r.lineId), 'warn') + kvRow('pinnedAt', esc(r.pinnedAt ?? ''), 'dim')
          : '<span class="dim">尚未标记（点击行首 ⚑，或按 M）</span>'}
        ${stored ? `<div class="dim" style="margin-top:6px">raw: ${esc(stored)}</div>` : ''}
      </div>
      <button type="button" class="probe-clear" id="probe-clear-review">清除复核位置</button>
    </section>

    <section class="probe-section">
      <h4>当前可见行（参考线 150px）</h4>
      <div class="probe-kv" id="probe-visible"></div>
    </section>

    <section class="probe-section">
      <h4>锚定与布局指标</h4>
      <div class="probe-kv" id="probe-metric"></div>
    </section>

    <section class="probe-section">
      <h4>请求流水（URL → 场次/语言 → 是否上屏）</h4>
      <div class="req-list" id="probe-requests">
        ${reqs.length ? reqs.map(reqRow).join('') : '<div class="probe-empty">展开场次后，这里逐条显示 /data/scenes/&lt;场次&gt;.&lt;语言&gt;.json 请求。</div>'}
      </div>
    </section>`
  const clearBtn = $('#probe-clear-review', els.probeBody)
  if (clearBtn) clearBtn.addEventListener('click', clearSavedReview)
  updateProbeLive()
}

function reqRow(r) {
  const stateLabel = { pending: '加载中', ok: '200', 'http-error': `HTTP ${r.status ?? ''}`, error: '失败', aborted: '已取消' }[r.state] ?? r.state
  const applied = r.applied === true ? '<span class="req-state ok">已上屏</span>'
    : r.applied === false ? '<span class="req-state stale">迟到·未上屏</span>' : ''
  return `
    <div class="req-row">
      <div class="r-top">
        <span class="req-tag scene">${esc(r.sceneId ?? 'program')}</span>
        ${r.lang ? `<span class="req-tag lang">${esc(r.lang)}</span>` : ''}
        <span class="req-state ${r.state}">${esc(stateLabel)}${r.ms != null ? ` · ${r.ms}ms` : ''}</span>
        ${applied}
      </div>
      <div class="req-url">${esc(r.url)}</div>
      ${r.note ? `<div class="req-note">${esc(r.note)}</div>` : ''}
    </div>`
}

function updateProbeLive() {
  const vis = $('#probe-visible', els.probeBody)
  if (vis) {
    const v = visibleLineAtReference(els.scroller, 150)
    const row = state.anchorLineId ? rowEl(els.scroller, state.anchorLineId) : null
    const y = relativeTop(els.scroller, row)
    vis.innerHTML =
      kvRow('reader', `${esc(state.sceneId)} / ${esc(state.mode)}`) +
      kvRow('lineId', esc(state.anchorLineId ?? '—'), 'warn') +
      kvRow('参考线最近', esc(v?.lineId ?? '—')) +
      kvRow('行顶偏移', y == null ? '—' : `${y.toFixed(1)}px`)
  }
  const met = $('#probe-metric', els.probeBody)
  if (met) {
    const last = state.metrics.compensations.at(-1)
    const drift = last?.residualPx
    const driftCls = drift == null ? 'dim' : drift <= 3 ? 'drift-good' : 'drift-bad'
    met.innerHTML =
      kvRow('上次补偿残差', drift == null ? '—' : `${drift}px（目标 ≤3px）`, driftCls) +
      kvRow('加载后累计 CLS', state.metrics.cls.toFixed(4), 'dim') +
      (state.pixelTrace?.samples?.length ? kvRow('像素采样', `${state.pixelTrace.samples.length} 帧 / 最大偏差 ${state.pixelTrace.maxDriftPx ?? '—'}px`, state.pixelTrace.maxDriftPx <= 3 ? 'ok' : 'bad') : '')
  }
}

net.subscribe(() => renderProbe())

/* ---------------- 探针开关（窄屏抽屉） ---------------- */
function setProbeOpen(open) {
  state.probeOpen = open
  els.probeDock.classList.toggle('open', open)
  els.probeMask.classList.toggle('show', open && window.innerWidth <= 1180)
  els.probeToggle.setAttribute('aria-pressed', String(open))
}
els.probeToggle.addEventListener('click', () => setProbeOpen(!state.probeOpen))
els.probeClose.addEventListener('click', () => setProbeOpen(false))
els.probeMask.addEventListener('click', () => setProbeOpen(false))
window.addEventListener('resize', () => setProbeOpen(state.probeOpen))
setProbeOpen(window.innerWidth > 1180)

/* ============================== 事件委托 ============================== */

els.nav.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-scene]')
  if (btn) selectScene(btn.dataset.scene)
})

document.querySelector('.mode-switch').addEventListener('click', (e) => {
  const btn = e.target.closest('[data-mode]')
  if (btn) setMode(btn.dataset.mode)
})

els.chips.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-retry]')
  if (btn) retryChunk(btn.dataset.retry)
})

els.reader.addEventListener('click', (e) => {
  const pin = e.target.closest('[data-pin-line]')
  if (pin) {
    e.stopPropagation()
    pinLine(pin.dataset.pinLine)
    return
  }
  const cell = e.target.closest('[data-lang-cell]')
  if (cell) state.focusLang = cell.dataset.langCell
  const row = e.target.closest('.line-row[data-line-id]')
  if (row) {
    state.anchorLineId = row.dataset.lineId
    paintCurrentRow()
    updateCurrentReadout()
    updateProbeLive()
  }
})

document.addEventListener('keydown', (e) => {
  if (e.target.closest('input,textarea,select,[contenteditable="true"]')) return
  if (e.key === 'm' || e.key === 'M') {
    if (state.anchorLineId) pinLine(state.anchorLineId)
  }
  if (e.key === 'p' || e.key === 'P') setProbeOpen(!state.probeOpen)
})

/* CLS 观测（真实布局偏移证据） */
try {
  new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) {
      if (!entry.hadRecentInput) state.metrics.cls += entry.value
    }
    updateProbeLive()
  }).observe({ type: 'layout-shift', buffered: true })
} catch { /* 旧浏览器忽略 */ }

/* ============================== URL 同步 / 场景徽章 ============================== */

function syncURL() {
  const url = new URL(location.href)
  url.searchParams.set('scene', state.sceneId)
  url.searchParams.set('lang', state.mode)
  history.replaceState(null, '', url.pathname + url.search)
}

async function loadScenarioBadge() {
  try {
    const res = await fetch('/__scenario', { cache: 'no-store' })
    if (!res.ok) return
    const info = await res.json()
    state.scenario = info
    if (info?.id && info.id !== 'normal') {
      els.badge.textContent = `回放场景：${info.title ?? info.id}`
      els.badge.classList.add('live')
    }
  } catch { /* 非样例服务器（纯静态）时无徽章 */ }
}

/* ============================== 自动化 / 回放对照 API ============================== */

window.__REH__ = {
  getSnapshot() {
    return {
      ready: Boolean(state.program),
      sceneId: state.sceneId,
      mode: state.mode,
      anchorLineId: state.anchorLineId,
      focusLang: state.focusLang,
      review: state.review ? { ...state.review } : null,
      storageReview: (() => {
        try { return JSON.parse(localStorage.getItem('festival-rehearsal:review:v1') ?? 'null') } catch { return null }
      })(),
      viewSeq: state.viewSeq,
      chunks: Object.fromEntries(
        [...state.chunks.entries()].map(([k, e]) => [
          k,
          { status: e.status, statusCode: e.error?.status ?? null, lineCount: e.data?.lines?.length ?? 0, reqId: e.reqId },
        ]),
      ),
      net: net.snapshot(),
      metrics: {
        cls: state.metrics.cls,
        compensations: state.metrics.compensations.slice(-10),
        lastPlace: state.metrics.lastPlace ?? null,
      },
      scenario: state.scenario,
      visibleLine: visibleLineAtReference(els.scroller, 150),
      currentRowRect: (() => {
        const el = state.anchorLineId ? rowEl(els.scroller, state.anchorLineId) : null
        if (!el) return null
        const s = els.scroller.getBoundingClientRect()
        const r = el.getBoundingClientRect()
        return { viewportTop: Math.round(r.top * 100) / 100, relativeTop: Math.round((r.top - s.top) * 100) / 100, height: Math.round(r.height * 100) / 100 }
      })(),
      url: location.href,
    }
  },
  async selectScene(id) { await selectScene(id) },
  async setMode(m) { await setMode(m) },
  pinLine(lineId, lang) { return pinLine(lineId, lang) },
  setAnchor(lineId) {
    state.anchorLineId = lineId
    paintCurrentRow()
    updateCurrentReadout()
    updateProbeLive()
    return state.anchorLineId
  },
  clearReview() { clearSavedReview() },
  async retry(key) { await retryChunk(key) },
  placeLine(lineId, offset = READ_OFFSET) {
    state.anchorLineId = lineId
    paintCurrentRow()
    return placeLineAt(els.scroller, lineId, offset)
  },
  async reloadRestore() {
    // 供回放调用：回到干净 URL 并由初始化逻辑按 localStorage 恢复
    location.href = '/rehearsal/'
  },
  startPixelTrace(lineId) {
    stopPixelTrace()
    const samples = []
    const t0 = performance.now()
    let maxDrift = 0
    let base = null
    const loop = () => {
      const el = rowEl(els.scroller, lineId)
      const y = relativeTop(els.scroller, el)
      const t = performance.now() - t0
      if (y != null) {
        samples.push({ t: Math.round(t), y: Math.round(y * 100) / 100 })
        if (base === null && samples.length > 20) base = y
        if (base !== null) maxDrift = Math.max(maxDrift, Math.abs(y - base))
      }
      state.pixelTrace = { lineId, samples, maxDriftPx: Math.round(maxDrift * 100) / 100 }
      state.pixelTrace.raf = requestAnimationFrame(loop)
    }
    state.pixelTrace = { lineId, samples, maxDriftPx: 0, raf: 0 }
    state.pixelTrace.raf = requestAnimationFrame(loop)
    return true
  },
  stopPixelTrace() {
    if (state.pixelTrace?.raf) cancelAnimationFrame(state.pixelTrace.raf)
    const trace = state.pixelTrace
    state.pixelTrace = null
    updateProbeLive()
    return trace ? { lineId: trace.lineId, samples: trace.samples, maxDriftPx: trace.maxDriftPx } : null
  },
}

function stopPixelTrace() {
  if (state.pixelTrace?.raf) cancelAnimationFrame(state.pixelTrace.raf)
  state.pixelTrace = null
}

/* ============================== 启动 ============================== */

async function boot() {
  renderProbe()
  try {
    state.program = await loadProgram()
    for (const s of state.program.scenes) state.scenes.set(s.id, s)
    els.brandSub.textContent = `${state.program.name} · ${state.program.date}`
    renderNav()
  } catch (err) {
    els.reader.innerHTML = `<div class="panel-state error"><h3>节目单加载失败</h3><p>${esc(err.message)}</p>
      <button type="button" class="btn btn-primary" id="boot-retry">重新加载</button></div>`
    $('#boot-retry')?.addEventListener('click', () => location.reload())
    return
  }

  loadScenarioBadge()

  const params = new URLSearchParams(location.search)
  const urlScene = params.get('scene')
  const urlLang = params.get('lang')
  const urlLine = params.get('line')
  const saved = loadReview()
  state.review = saved

  let initial
  if (urlScene && state.scenes.has(urlScene)) {
    initial = {
      sceneId: urlScene,
      mode: ['zh', 'en', 'both'].includes(urlLang) ? urlLang : 'zh',
      lineId: urlLine || null,
      placeOffset: READ_OFFSET,
    }
  } else if (saved && state.scenes.has(saved.sceneId)) {
    initial = {
      sceneId: saved.sceneId,
      mode: saved.lang === 'en' ? 'en' : 'zh',
      lineId: saved.lineId,
      placeOffset: READ_OFFSET,
    }
    announce(`已恢复复核位置：${saved.sceneId} / ${saved.lang} / ${saved.lineId}`)
  } else {
    initial = { sceneId: state.program.cue.currentSceneId, mode: 'zh', lineId: null }
  }
  await openSelection(initial)
  // 首屏加载造成的偏移不计入“延迟内容到位”的观测基线
  state.metrics.cls = 0
}

boot()
