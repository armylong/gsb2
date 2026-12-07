/**
 * 离开守卫（演练核心）
 *
 * 单一拦截点：router.beforeEach。无论离开动作来自目录链接、面包屑还是
 * 浏览器前进/后退，都走同一套规则：
 *   1. 没有未保存改动（或内容已改回已保存版本）→ 直接放行
 *   2. 有改动 → 弹窗：保存后离开 / 丢弃离开 / 留下
 *   3. 保存途中再点别处 → 只更新“将要去哪”，保存结束只落实一次离开
 *   4. 保存失败 → 原稿与编辑稿都保留，可重试、丢弃或留下
 *
 * 跨页隔离：每次进入编辑区生成新的 sessionId，迟到的保存结果按会话校验，
 * 会话不匹配一律丢弃，不允许动到新页面。
 */
import { reactive, readonly } from 'vue'
import type { Router } from 'vue-router'
import type { GuardStatus, LogEntry, PendingNav, PopInfo, ViewSnapshot } from '../types'
import { useDrafts } from './drafts'
import {
  fakeSave,
  injectOrphanResult,
  nextToken,
  setSaveMode,
  type SaveMode
} from '../services/fakeSave'
import { currentSpyPosition, stashPopInfo, takePopInfo } from '../router/popSpy'

export interface EditorHandle {
  draftId: string
  /** 每次挂载递增；迟到结果只认发起时的会话 */
  sessionId: number
  isDirty(): boolean
  getValue(): string
  getSaved(): string
  snapshot(): ViewSnapshot
  restoreView(v: ViewSnapshot): void
}

interface GuardState {
  status: GuardStatus
  pending: PendingNav | null
  saveMode: SaveMode
  saveError: string | null
  logs: LogEntry[]
}

let router: Router | null = null
let active: EditorHandle | null = null
let sessionSeq = 1
let tokenSeq = 1
let logSeq = 1
let pendingSource: string | null = null
/**
 * 正在落实离开的编辑会话 id：commitLeave 触发的二次 beforeEach 放行，
 * 避免尚未卸载的旧脏编辑器被重复拦截。新编辑会话 id 不同，不受影响。
 * 不按布尔实现，是因为重复导航（目标就是当前页）不会触发 afterEach 复位。
 */
let leavingSessionId: number | null = null

const drafts = useDrafts()

const state = reactive<GuardState>({
  status: 'idle',
  pending: null,
  saveMode: 'success',
  saveError: null,
  logs: []
})

function addLog(text: string, tone: LogEntry['tone'] = 'info'): void {
  state.logs.unshift({
    id: logSeq++,
    time: new Date().toLocaleTimeString('zh-CN', { hour12: false }),
    text,
    tone
  })
  if (state.logs.length > 60) state.logs.length = 60
}

function describe(fullPath: string): string {
  const match = /^\/drafts\/([^/?#]+)/.exec(fullPath)
  if (match) {
    const doc = drafts.getDraft(match[1])
    return doc ? doc.title : `未知草稿（${match[1]}）`
  }
  if (fullPath === '/' || fullPath.startsWith('/?')) return '目录页'
  return fullPath
}

export function nextSessionId(): number {
  return sessionSeq++
}

export function registerEditor(handle: EditorHandle): void {
  active = handle
}

export function unregisterEditor(handle: EditorHandle): void {
  if (active === handle) active = null
}

export function getActiveEditor(): EditorHandle | null {
  return active
}

/** 所有页内链接 / 面包屑的统一入口，真正的规则仍由 beforeEach 兜底 */
export function navigateTo(fullPath: string, source: string): void {
  if (!router) return
  pendingSource = source
  // 守卫返回 false 时 push 会以 abort 失败 reject，这是预期行为，吞掉即可
  void router.push(fullPath).catch(() => {})
}

function makePending(
  kind: PendingNav['kind'],
  fullPath: string,
  source: string,
  view: ViewSnapshot,
  popInfo: PopInfo | null = null
): PendingNav {
  return {
    token: tokenSeq++,
    saveToken: null,
    kind,
    fullPath,
    // delta 来自经典脚本在 pop 瞬间按 history 位置差算出的结果；push 为 0
    delta: popInfo ? popInfo.delta : 0,
    popInfo,
    source,
    label: describe(fullPath),
    view
  }
}

/** 弹窗未决期间又点了新去处：只换目标、换新 token，不产生第二次离开 */
function retarget(
  kind: PendingNav['kind'],
  fullPath: string,
  source: string,
  popInfo: PopInfo | null
): void {
  const prev = state.pending
  if (!prev || !active) return
  const next = makePending(kind, fullPath, source, prev.view, popInfo)
  // 在途保存不取消：新意图继承旧保存令牌，结果回来仍能对得上账
  next.saveToken = prev.saveToken
  state.pending = next
  addLog(
    `保存/弹窗未决，离开目标改向为「${next.label}」（意图 token ${prev.token} → ${next.token}，保存令牌 ${next.saveToken ?? '无'} 不变），最终只落实一次离开`,
    'warn'
  )
}

/** 真正落实一次离开：pop 走 router.go 保持历史位置，push 走 router.push */
function commitLeave(): void {
  const nav = state.pending
  if (!nav || !router) return
  state.pending = null
  state.status = 'idle'
  state.saveError = null
  leavingSessionId = active?.sessionId ?? null
  if (nav.kind === 'pop' && nav.popInfo) {
    // 第一次 beforeEach 已 takePopInfo 取走探针信息，落实前放回，让二次 beforeEach 仍识别为 pop
    const delta = nav.popInfo.delta
    stashPopInfo(nav.popInfo)
    addLog(
      `按原方向落实浏览器${delta < 0 ? '后退' : '前进'} ${Math.abs(delta)} 步 → ${nav.label}`,
      'ok'
    )
    router.go(delta)
  } else {
    addLog(`落实页内跳转 → ${nav.label}`, 'ok')
    // 重复导航（目标即当前页）不会触发 afterEach，在 catch 里解除会话放行标记
    void router.push(nav.fullPath).catch(() => {
      if (active?.sessionId === leavingSessionId) leavingSessionId = null
    })
  }
}

async function runSave(nav: PendingNav, editor: EditorHandle): Promise<void> {
  state.status = 'saving'
  state.saveError = null
  // 保存令牌在本次在途保存期间固定；即便用户改向也不换，保证结果能对上账
  const saveToken = nav.saveToken ?? nav.token
  nav.saveToken = saveToken
  const content = editor.getValue()
  addLog(
    `开始保存「${editor.draftId}」（意图 token ${nav.token}，保存令牌 ${saveToken}，编辑会话 ${editor.sessionId}，模式=${state.saveMode}）…`,
    'info'
  )
  const res = await fakeSave({
    token: saveToken,
    sessionId: editor.sessionId,
    draftId: editor.draftId,
    content
  })

  // ① 会话校验：已经换到别的草稿，迟到结果一律不认，不写库、不动新页
  const nowEditor = active
  if (!nowEditor || nowEditor.sessionId !== editor.sessionId) {
    addLog(
      `迟到的保存结果返回，但当前编辑会话已变（${editor.sessionId} → ${nowEditor ? nowEditor.sessionId : '无'}），结果丢弃，新页内容不受影响`,
      'warn'
    )
    return
  }
  // ② 保存令牌校验：弹窗已被关闭/重启（丢弃、留下或新一轮保存），旧结果不再触发离开
  if (state.pending?.saveToken !== saveToken) {
    addLog(`保存结果返回，但本轮离开流程已结束（保存令牌 ${saveToken} 失效），停留在当前页`, 'warn')
    if (state.status === 'saving') state.status = 'asking'
    return
  }

  if (res.ok) {
    drafts.saveDraft(editor.draftId, content)
    addLog('保存成功，已保存版本已更新（刷新浏览器可恢复该版本）', 'ok')
    commitLeave()
  } else {
    state.status = 'saveFailed'
    state.saveError = res.reason ?? '保存失败'
    addLog(`保存失败：${state.saveError}。原稿与编辑内容均保留，可核对后重试 / 丢弃 / 留下`, 'error')
  }
}

/** 弹窗按钮：保存后离开 */
export function saveAndLeave(): void {
  const nav = state.pending
  const editor = active
  if (!nav || !editor) return
  void runSave(nav, editor)
}

/** 失败后重试：复用同一目标，但换新意图 token、新保存令牌重新走一遍保存 */
export function retrySaveAndLeave(): void {
  const nav = state.pending
  const editor = active
  if (!nav || !editor) return
  const fresh = makePending(nav.kind, nav.fullPath, nav.source, nav.view, nav.popInfo)
  state.pending = fresh
  addLog(`重试保存（新意图 token ${fresh.token}），目标仍为「${fresh.label}」`, 'info')
  void runSave(fresh, editor)
}

/** 弹窗按钮：丢弃本次编辑后离开 */
export function discardAndLeave(): void {
  const nav = state.pending
  if (!nav) return
  addLog(`已丢弃本次编辑（未写入已保存版本），离开 → ${nav.label}`, 'warn')
  commitLeave()
}

/** 弹窗按钮：留下，并还原拦截瞬间的选区与滚动 */
export function stay(): void {
  const nav = state.pending
  if (!nav) return
  const view = nav.view
  addLog('选择留下：恢复刚才的选区与滚动位置；浏览器历史不新增条目', 'info')
  state.pending = null
  state.status = 'idle'
  state.saveError = null
  active?.restoreView(view)
}

/** 演练动作：注入一个比正常返回更晚的保存结果，验证跨页隔离 */
export function injectOrphan(): void {
  const editor = active
  if (!editor) {
    addLog('注入失败：请先进入某个草稿编辑区', 'warn')
    return
  }
  const token = nextToken()
  addLog(
    `已注入一个约 1.5s 后返回的迟到保存结果（会话 ${editor.sessionId}），请立刻切到别的草稿`,
    'info'
  )
  void injectOrphanResult({
    token,
    sessionId: editor.sessionId,
    draftId: editor.draftId,
    content: editor.getValue()
  }).then((res) => {
    const now = active
    if (!now || now.sessionId !== editor.sessionId) {
      addLog(
        `迟到结果返回（ok=${res.ok}）：发起会话 ${editor.sessionId} ≠ 当前会话 ${now ? now.sessionId : '无'}，已丢弃，新页一字未动`,
        'warn'
      )
    } else {
      addLog('迟到结果返回时仍停在原页面，未形成跨页迟到场景（请切走后再试）', 'info')
    }
  })
}

export function changeSaveMode(mode: SaveMode): void {
  setSaveMode(mode)
  state.saveMode = mode
  addLog(`假保存模式切换为：${mode}`, 'info')
}

export function clearLogs(): void {
  state.logs = []
}

export function installGuard(target: Router): void {
  router = target

  router.beforeEach((to) => {
    const source = takePopInfo()
    const inAppSource = pendingSource
    pendingSource = null
    const editor = active

    // 闸门：这是守卫自己 commitLeave 触发的导航，旧编辑器尚未卸载也直接放行。
    // 用过后立刻清除，避免 afterEach 异常未触发时会话 id 滞留、将来误放行。
    if (editor && leavingSessionId === editor.sessionId) {
      leavingSessionId = null
      return true
    }

    // 规则 1：没有活动编辑区或没有改动（含“改回原值”）→ 直接放行
    if (!editor || !editor.isDirty()) return true

    // 规则 3：弹窗/保存未决期间的再次尝试 → 只改目标，绝不落实第二次离开
    if (state.pending) {
      if (source) {
        retarget('pop', source.fullPath, '浏览器前进/后退', source)
      } else {
        retarget('push', to.fullPath, inAppSource ?? '页内链接', null)
      }
      return false
    }

    // 规则 2：拦下离开，记录视口快照供“留下”还原
    const view = editor.snapshot()
    if (source) {
      state.pending = makePending('pop', source.fullPath, '浏览器前进/后退', view, source)
    } else {
      state.pending = makePending('push', to.fullPath, inAppSource ?? '页内链接', view)
    }
    state.status = 'asking'
    state.saveError = null
    addLog(`检测到未保存改动，拦下离开 → ${state.pending.label}（来源：${state.pending.source}）`, 'warn')
    return false
  })

  router.afterEach((to) => {
    // 兜底复位（正常情况下 beforeEach 闸门已清）
    leavingSessionId = null
    const position = window.history.state?.position ?? currentSpyPosition()
    addLog(`到达「${describe(to.fullPath)}」，history.position=${position}`, 'info')
  })
}

export function useLeaveGuard() {
  return {
    state: readonly(state),
    saveAndLeave,
    retrySaveAndLeave,
    discardAndLeave,
    stay,
    injectOrphan,
    changeSaveMode,
    clearLogs
  }
}
