// 前场屏入口：只读。冷开只请求 /data/program.json（节目单 + 当前/下一场提示），
// 绝不请求任何 scenes/<id>/<lang>.json 注释 chunk，也不加载网络字体。
import './foh.css'

const PROGRAM_URL = '/data/program.json'
const REVIEW_HINT = '导演联排视图'

const state = {
  program: null,
  view: 'board', // board | program
  selectedSceneId: null,
  loadError: null,
  lastLoadedAt: null,
}

const $ = (sel, root = document) => root.querySelector(sel)
const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))

const live = $('#live')
function announce(msg) {
  live.textContent = ''
  setTimeout(() => (live.textContent = msg), 30)
}

function tickClock() {
  const now = new Date()
  const pad = (n) => String(n).padStart(2, '0')
  $('#clock-time').textContent = `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`
  const week = ['日', '一', '二', '三', '四', '五', '六'][now.getDay()]
  $('#clock-date').textContent = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} 周${week}`
}
setInterval(tickClock, 1000)
tickClock()

function sceneById(id) {
  return state.program?.scenes.find((s) => s.id === id) ?? null
}

function renderBoard() {
  const root = $('#view-board')
  const p = state.program
  if (!p) {
    root.innerHTML = state.loadError
      ? `<div class="state-card error-card">
           <h2>节目资料暂时读不到</h2>
           <p>${esc(state.loadError)}</p>
           <p style="margin-top:18px"><button class="btn btn-primary" id="btn-retry">重新读取</button></p>
         </div>`
      : `<div class="state-card"><span class="loading-bar"></span><p style="margin-top:16px">正在读取节目单与当前提示…</p></div>`
    const btn = $('#btn-retry', root)
    if (btn) btn.addEventListener('click', loadProgram)
    return
  }

  const current = sceneById(p.cue.currentSceneId)
  const next = sceneById(p.cue.nextSceneId) ?? p.scenes[0]
  state.selectedSceneId = state.selectedSceneId && sceneById(state.selectedSceneId) ? state.selectedSceneId : next.id

  root.innerHTML = `
    <div class="board-wrap">
      <div class="now-strip" data-foh-current="${esc(current?.id ?? '')}">
        <span class="live-dot" aria-hidden="true"></span>
        <span>正在联排 <b>${esc(current ? `${String(current.order).padStart(2, '0')} · ${current.title}` : '—')}</b></span>
        <span class="now-time">${esc(current?.time ?? '')}–${esc(current?.end ?? '')}</span>
      </div>

      <article class="cue-board" data-foh-next="${esc(next.id)}" aria-label="下一段提示牌">
        <div class="cue-label">下一段 · NEXT UP <span class="en">${esc(next.titleEn)}</span></div>
        <div class="cue-main">
          <div class="cue-index" aria-hidden="true">${String(next.order).padStart(2, '0')}</div>
          <div class="cue-title-block">
            <h2 class="cue-title">${esc(next.title)}</h2>
            <div class="cue-title-en">${esc(next.titleEn)}</div>
            <div class="cue-meta">
              <span class="meta-chip">${esc(next.time)} 开场</span>
              <span class="meta-chip">时长 ${next.durationMin} 分钟</span>
              <span class="meta-chip">${esc(kindLabel(next.kind))}</span>
              <span class="meta-chip">${next.langs.includes('en') ? '双语注释就绪' : '英文注释待稿'}</span>
            </div>
          </div>
        </div>
        <p class="cue-prompt" data-cue-field="headline">${esc(next.cue?.headline ?? '')}</p>
        <p class="cue-detail" data-cue-field="detail">${esc(next.cue?.detail ?? '')}</p>
        <div class="gear-row">${(next.cue?.gear ?? []).map((g) => `<span class="gear-chip">${esc(g)}</span>`).join('')}</div>
      </article>

      <div class="board-foot">
        <span>${esc(p.cue.boardFootnote ?? '')}</span>
        <span style="margin-left:auto">按 <kbd>1</kbd> 提示牌 · <kbd>2</kbd> 长节目单 · 资料更新于 ${new Date(p.generatedAt).toLocaleTimeString('zh-CN', { hour12: false })}</span>
      </div>
    </div>`
}

function kindLabel(kind) {
  return { opening: '开场', band: '乐队', talk: '串场对谈', choir: '合唱', performance: '表演旁白', finale: '压轴', closing: '谢幕' }[kind] ?? kind
}

function renderProgramList() {
  const list = $('#scene-list')
  const p = state.program
  if (!p) {
    list.innerHTML = ''
    return
  }
  $('#program-meta').textContent = `${p.scenes.length} 个场次 · ${p.date} · ${p.venue} · 只读`
  list.innerHTML = p.scenes
    .map((s) => {
      const sel = s.id === state.selectedSceneId
      return `
      <button type="button" class="scene-item" data-foh-scene="${esc(s.id)}" aria-pressed="${sel}">
        <span class="scene-no">${String(s.order).padStart(2, '0')}</span>
        <span class="scene-name">
          <b>${esc(s.title)}</b>
          <span>${esc(s.titleEn)}</span>
        </span>
        <span>
          <span class="scene-time">${esc(s.time)}–${esc(s.end)}</span>
          <span class="lang-dots">
            <span class="lang-dot ${s.langs.includes('zh') ? 'on' : 'miss'}">中</span>
            <span class="lang-dot ${s.langs.includes('en') ? 'on' : 'miss'}">EN</span>
          </span>
        </span>
      </button>`
    })
    .join('')
  list.querySelectorAll('[data-foh-scene]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.selectedSceneId = btn.dataset.fohScene
      renderProgramList()
      renderSceneDetail()
      announce(`已选择场次 ${state.selectedSceneId}`)
    })
  })
}

function renderSceneDetail() {
  const aside = $('#scene-detail')
  const s = sceneById(state.selectedSceneId)
  if (!s) {
    aside.innerHTML = '<div class="d-empty">选择左侧任一场次，查看该场的前场提示与设备要点。</div>'
    return
  }
  aside.innerHTML = `
    <div class="d-index">SCENE ${String(s.order).padStart(2, '0')} · ${esc(s.kind.toUpperCase())}</div>
    <h3>${esc(s.title)}</h3>
    <div class="d-en">${esc(s.titleEn)}</div>
    <div class="d-meta">
      <span class="meta-chip">${esc(s.time)}–${esc(s.end)}</span>
      <span class="meta-chip">${s.durationMin} 分钟</span>
      <span class="meta-chip">${s.lineCount} 条发言</span>
    </div>
    <div class="d-section-label">前场提示</div>
    <p class="d-prompt" data-cue-field="headline">${esc(s.cue?.headline ?? '')}</p>
    <div class="d-section-label">执行说明</div>
    <p class="d-detail">${esc(s.cue?.detail ?? '')}</p>
    <div class="d-section-label">设备与岗位</div>
    <div class="gear-row">${(s.cue?.gear ?? []).map((g) => `<span class="gear-chip">${esc(g)}</span>`).join('')}</div>
    <div class="d-section-label">注释状态</div>
    <p class="d-detail">中文注释：${s.langs.includes('zh') ? '已随节目单可用' : '未提供'}；英文注释：${
      s.langs.includes('en') ? '导演联排视图展开该场时按语言单独加载' : '尚未到稿（联排视图中会显示未到达，不影响前场）'
    }。</p>`
}

function switchView(view, { updateHash = true } = {}) {
  if (view !== 'board' && view !== 'program') view = 'board'
  state.view = view
  $('#view-board').hidden = view !== 'board'
  $('#view-program').hidden = view !== 'program'
  $('#tab-board').setAttribute('aria-pressed', String(view === 'board'))
  $('#tab-program').setAttribute('aria-pressed', String(view === 'program'))
  if (updateHash) {
    const hash = view === 'program' ? '#program' : ''
    history.replaceState(null, '', hash || location.pathname)
  }
  if (view === 'program') {
    renderProgramList()
    renderSceneDetail()
  }
}

$('#tab-board').addEventListener('click', () => switchView('board'))
$('#tab-program').addEventListener('click', () => switchView('program'))
window.addEventListener('keydown', (e) => {
  if (e.target.closest('input,textarea,select')) return
  if (e.key === '1') switchView('board')
  if (e.key === '2') switchView('program')
})
window.addEventListener('hashchange', () => switchView(location.hash === '#program' ? 'program' : 'board', { updateHash: false }))

async function loadProgram() {
  state.loadError = null
  if (!state.program) renderBoard()
  try {
    const res = await fetch(PROGRAM_URL, { cache: 'no-store', headers: { Accept: 'application/json' } })
    if (!res.ok) throw new Error(`节目单接口返回 HTTP ${res.status}`)
    const program = await res.json()
    if (!program || !Array.isArray(program.scenes) || !program.cue) throw new Error('节目单内容结构不完整')
    state.program = program
    state.lastLoadedAt = new Date()
    $('#brand-name').textContent = program.name
    $('#brand-sub').textContent = `${program.date} · ${program.venue} · ${program.sceneCount} 个场次 · 前场只读`
    renderBoard()
    if (state.view === 'program') {
      renderProgramList()
      renderSceneDetail()
    }
  } catch (err) {
    state.loadError = err?.message ?? String(err)
    renderBoard()
    announce(`节目单加载失败：${state.loadError}`)
  }
}

// 轻量轮询：导演推进提示时前场牌能更新；保留用户在长节目单里选中的场次。
setInterval(() => {
  if (document.visibilityState === 'visible') loadProgram()
}, 20000)
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') loadProgram()
})

// 自动化/回放对照接口（只读快照）。
window.__FOH__ = {
  getState() {
    return {
      ready: Boolean(state.program),
      view: state.view,
      currentSceneId: state.program?.cue?.currentSceneId ?? null,
      nextSceneId: state.program?.cue?.nextSceneId ?? null,
      selectedProgramSceneId: state.selectedSceneId,
      loadError: state.loadError,
      lastLoadedAt: state.lastLoadedAt?.toISOString?.() ?? null,
      requestedSceneChunks: performance
        .getEntriesByType('resource')
        .map((e) => e.name)
        .filter((u) => u.includes('/data/scenes/')),
    }
  },
  switchView,
}

switchView(location.hash === '#program' ? 'program' : 'board', { updateHash: false })
loadProgram()
announce(REVIEW_HINT ? '前场提示牌已启动' : '')
