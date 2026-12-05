import { nextTick } from 'vue'
import { ReplayEngine } from './replay'
import { buildScenarios } from '../data/generator'
import { feed, reading, resetFeed, toast } from '../store/console'
import {
  jumpNew,
  moveSelection,
  setFollowing,
  toggleExpand,
} from '../store/navigation'
import { keeper } from '../ui/keeper'

/** 两套可暂停重放的样例（种子固定，每次重建内容一致） */
export const scenarios = buildScenarios()

let engine: ReplayEngine | null = null

export function currentEngine(): ReplayEngine | null {
  return engine
}

/** 载入并自动播放某个样例 */
export function loadScenario(id: string, autoplay = true) {
  engine?.stop()
  const scenario = scenarios.find((s) => s.id === id) ?? scenarios[0]
  resetFeed(scenario.id, scenario.cues.length)
  engine = new ReplayEngine(scenario, {
    onGateArmed: (hint) => toast(hint, 'info', 4600),
    onFinish: () =>
      toast(`「${scenario.name}」回放完毕 —— 可继续翻页、筛选，或点「重新回放」`, 'success', 4200),
  })
  engine.speed = feed.speed
  if (autoplay) engine.start()

  // 列表渲染后停在底部（跟随态）
  void nextTick().then(() => {
    requestAnimationFrame(() => keeper.scrollToBottom(false))
  })
}

export function togglePlay() {
  if (!engine) return
  if (feed.status === 'finished') {
    replayCurrent()
    return
  }
  engine.toggle()
}

export function replayCurrent() {
  loadScenario(feed.scenarioId, true)
  toast('样例已从头重新回放', 'info', 1800)
}

export function setSpeed(s: number) {
  feed.speed = s
  engine?.setSpeed(s)
}

/**
 * 释放样例二的中段闸门。
 * @param simulate true = 由演示按钮触发：先把视图定位到中段并退出跟随，再触发补录
 */
export function releaseMidGate(simulate = false) {
  if (!engine || feed.scenarioId !== 'midbackfill' || feed.gateFired) return
  if (simulate) {
    reading.following = false
    void nextTick().then(() => keeper.scrollToRatio(0.42))
  }
  engine.releaseGate()
  toast('中段触发：连续补旧条目正在按发生时刻归位…', 'success', 3200)
}

/** EventFeed 滚动时调用：检测“用户翻到中段”并自动释放闸门 */
export function maybeTriggerMidGateFromScroll() {
  if (feed.scenarioId !== 'midbackfill' || !feed.gateArmed || feed.gateFired) return
  if (keeper.distanceToBottom() <= 320) return
  const ratio = keeper.viewportCenterRatio()
  if (ratio >= 0.2 && ratio <= 0.8) {
    releaseMidGate(false)
  }
}

/** 全局键盘快捷键（输入控件内不触发） */
export function installGlobalKeys() {
  window.addEventListener('keydown', onKeydown)
}

export function uninstallGlobalKeys() {
  window.removeEventListener('keydown', onKeydown)
}

function isEditableTarget(t: EventTarget | null): boolean {
  const el = t as HTMLElement | null
  if (!el) return false
  const tag = el.tagName
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable
}

function onKeydown(e: KeyboardEvent) {
  if (isEditableTarget(e.target)) return
  if (e.metaKey || e.ctrlKey || e.altKey) return

  if (reading.showHelp) {
    if (e.key === 'Escape' || e.key === '?' || e.key === 'Enter') {
      reading.showHelp = false
      e.preventDefault()
    }
    return
  }

  switch (e.key) {
    case 'ArrowDown':
    case 'j':
      e.preventDefault()
      moveSelection(1)
      break
    case 'ArrowUp':
    case 'k':
      e.preventDefault()
      moveSelection(-1)
      break
    case 'n':
      e.preventDefault()
      jumpNew(1)
      break
    case 'N':
      e.preventDefault()
      jumpNew(-1)
      break
    case 'Enter': {
      // 焦点在按钮上时交给原生点击；否则展开/收起选中卡片
      const target = e.target as HTMLElement | null
      if (target && (target.tagName === 'BUTTON' || target.tagName === 'A')) return
      if (reading.selectedId) {
        e.preventDefault()
        toggleExpand(reading.selectedId)
      }
      break
    }
    case 'f':
    case 'F':
      e.preventDefault()
      setFollowing(!reading.following)
      break
    case 'Escape':
      if (
        reading.processFilter !== 'all' ||
        reading.abnormalOnly
      ) {
        reading.processFilter = 'all'
        reading.abnormalOnly = false
        // memory 保留，EventFeed 的筛选回位 watcher 会恢复阅读位置
      }
      break
    case '?':
      reading.showHelp = true
      break
    default:
      break
  }
}
