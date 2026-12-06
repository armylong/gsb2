<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import { SEALS, getSeal } from '../seals'
import {
  StampGestureMachine,
  type AbortReason,
  type CancelReason,
  type PointerSample,
} from '../gesture/StampGestureMachine'
import {
  addLog,
  addStamp,
  currentSealId,
  setStationSeal,
  useDesk,
  type PageId,
  type StampSource,
} from '../stores/useDesk'
import SealMark from './SealMark.vue'

const props = withDefaults(
  defineProps<{
    pageId: PageId
    stationId: string
    /** 日志 / aria 里展示的工位名 */
    stationLabel?: string
    /** 密集页使用的小尺寸形态 */
    compact?: boolean
    /** 密集格左上角的短编号，如 A1 */
    code?: string
  }>(),
  { stationLabel: '', compact: false, code: '' },
)

const desk = useDesk(props.pageId)
const stationLabel = computed(() => props.stationLabel || props.stationId)
const sealId = computed(() => currentSealId(desk, props.stationId))
const seal = computed(() => getSeal(sealId.value))

const rootRef = ref<HTMLElement | null>(null)
const mainRef = ref<HTMLButtonElement | null>(null)
const menuRef = ref<HTMLDivElement | null>(null)
const optionRefs = new Map<string, HTMLElement>()
function setOptionRef(id: string) {
  // Vue 函数 ref 可能收到 Element 或组件实例，这里只用 HTMLElement
  return (el: Element | import('vue').ComponentPublicInstance | null) => {
    if (el instanceof HTMLElement) optionRefs.set(id, el)
    else optionRefs.delete(id)
  }
}

const menuOpen = ref(false)
const menuMode = ref<'gesture' | 'tap'>('tap')
const highlightId = ref<string | null>(null)
const menuPos = ref({ top: 0, left: 0, width: 248 })
const pulse = ref(false)
let pulseTimer: ReturnType<typeof setTimeout> | null = null
/** 最近一次短按手势的 id，盖出来的章和日志都带它，便于对账 */
let lastTapGestureId: number | null = null
const uid = `stamp-btn-${Math.random().toString(36).slice(2, 9)}`

/* ---------------- 手势命中与定位 ---------------- */

function hitOptionAt(x: number, y: number): string | null {
  for (const s of SEALS) {
    const el = optionRefs.get(s.id)
    if (!el) continue
    const r = el.getBoundingClientRect()
    const pad = 4
    if (x >= r.left - pad && x <= r.right + pad && y >= r.top - pad && y <= r.bottom + pad) {
      return s.id
    }
  }
  return null
}

function withinKeepRegion(x: number, y: number): boolean {
  const pad = 12
  const anchor = mainRef.value?.getBoundingClientRect()
  if (
    anchor &&
    x >= anchor.left - pad &&
    x <= anchor.right + pad &&
    y >= anchor.top - pad &&
    y <= anchor.bottom + pad
  ) {
    return true
  }
  const menu = menuRef.value?.getBoundingClientRect()
  if (
    menu &&
    x >= menu.left - pad &&
    x <= menu.right + pad &&
    y >= menu.top - pad &&
    y <= menu.bottom + pad
  ) {
    return true
  }
  return false
}

function placeMenu(): void {
  const anchor = mainRef.value?.getBoundingClientRect()
  if (!anchor) return
  const width = Math.min(props.compact ? 224 : 252, window.innerWidth - 16)
  const menuH = menuRef.value?.getBoundingClientRect().height ?? 320
  const gap = 8
  let left = anchor.left + anchor.width / 2 - width / 2
  left = Math.max(8, Math.min(left, window.innerWidth - width - 8))

  const spaceBelow = window.innerHeight - anchor.bottom
  const spaceAbove = anchor.top
  let top: number
  if (spaceBelow >= menuH + gap) {
    top = anchor.bottom + gap
  } else if (spaceAbove >= menuH + gap) {
    top = anchor.top - gap - menuH
  } else {
    // 上下都不够：贴顶，菜单内部滚动
    top = 8
  }
  top = Math.max(8, Math.min(top, window.innerHeight - 80))
  menuPos.value = { top: Math.round(top), left: Math.round(left), width }
}

/* ---------------- 菜单开关与选择 ---------------- */

function focusOption(id: string | null): void {
  const target = (id && optionRefs.get(id)) || menuRef.value?.querySelector<HTMLElement>('[data-seal-option]')
  target?.focus({ preventScroll: true })
}

function openMenu(mode: 'gesture' | 'tap'): void {
  menuMode.value = mode
  menuOpen.value = true
  highlightId.value = sealId.value
  // 通知同页其它同类组件收起自己的选择，保证同时只有一个面板
  window.dispatchEvent(new CustomEvent('stamp:menu-open', { detail: { uid } }))
  nextTick(() => {
    placeMenu()
    if (mode === 'tap') focusOption(sealId.value)
  })
  // 字体/内容渲染后再校正一次位置
  requestAnimationFrame(() => placeMenu())
}

function closeMenuAndFocus(): void {
  if (!menuOpen.value) return
  menuOpen.value = false
  highlightId.value = null
  // 无论从哪条路径打开/关闭，焦点都回到本组件那颗主按钮
  nextTick(() => {
    mainRef.value?.focus({ preventScroll: true })
  })
}

function cancelWithLog(reason: string, gestureId?: number | null): void {
  if (!menuOpen.value) return
  closeMenuAndFocus()
  addLog(desk, {
    stationId: props.stationId,
    stationLabel: stationLabel.value,
    kind: 'cancel-pick',
    tone: 'cancel',
    gestureId: gestureId ?? null,
    message: `没有选定章名，选择关闭（${reason}）`,
  })
}

function chooseSeal(id: string, source: 'drag' | 'tap' | 'keyboard', gestureId: number | null = null): void {
  const s = getSeal(id)
  setStationSeal(desk, props.stationId, id)
  const kind = source === 'drag' ? 'pick-drag' : source === 'keyboard' ? 'pick-keyboard' : 'pick-tap'
  const sourceText =
    source === 'drag'
      ? '当前手势内拖动到章名上松手'
      : source === 'keyboard'
        ? '键盘确认'
        : '松手后点按'
  addLog(desk, {
    stationId: props.stationId,
    stationLabel: stationLabel.value,
    kind,
    tone: 'pick',
    sealId: s.id,
    sealName: s.name,
    gestureId,
    message: `选定章名「${s.name}」（${sourceText}）；此后单击主按钮就盖这枚章`,
  })
  closeMenuAndFocus()
  buzz(8)
}

function openMenuFromKeyboard(): void {
  openMenu('tap')
  addLog(desk, {
    stationId: props.stationId,
    stationLabel: stationLabel.value,
    kind: 'longpress-open',
    tone: 'pick',
    message: '通过键盘/▾按钮打开章名选择（↑↓ 切换，Enter 确认，Esc 取消）',
  })
}

function onOptionClick(e: MouseEvent, id: string): void {
  // 键盘触发的 click detail 为 0，指针点按为 1
  chooseSeal(id, e.detail === 0 ? 'keyboard' : 'tap')
}

function onCancelButton(): void {
  cancelWithLog('点击取消按钮')
}

/* ---------------- 盖章（普通操作） ---------------- */

function triggerPulse(): void {
  pulse.value = true
  if (pulseTimer) clearTimeout(pulseTimer)
  pulseTimer = setTimeout(() => {
    pulse.value = false
  }, 280)
}

function buzz(ms: number): void {
  try {
    const nav = navigator as Navigator & { vibrate?: (pattern: number) => boolean }
    nav.vibrate?.(ms)
  } catch {
    /* 不支持震动的设备忽略 */
  }
}

function stamp(source: StampSource, gestureId: number | null): void {
  const s = seal.value
  const mark = addStamp(desk, {
    stationId: props.stationId,
    stationLabel: stationLabel.value,
    sealId: s.id,
    source,
    gestureId,
  })
  const sourceText = source === 'keyboard' ? '键盘 Enter/Space' : source === 'repro' ? '复现脚本' : '单击/轻点'
  addLog(desk, {
    stationId: props.stationId,
    stationLabel: stationLabel.value,
    kind: 'tap-stamp',
    tone: 'stamp',
    sealId: s.id,
    sealName: s.name,
    stampId: mark.id,
    gestureId,
    message: `${sourceText} → 盖下「${s.name}」${s.face}（${mark.id}）`,
  })
  triggerPulse()
  buzz(10)
}

function onPrimaryClick(e: MouseEvent): void {
  // 走到这里说明文档捕获阶段的 ClickGuard 没有吞掉它：
  // 即真实短按的 click 或键盘激活，盖章且只盖一次。
  const viaKeyboard = e.detail === 0
  stamp(viaKeyboard ? 'keyboard' : 'tap', lastTapGestureId)
  lastTapGestureId = null
}

function onMainKeydown(e: KeyboardEvent): void {
  if (e.key === 'ArrowDown' && e.altKey) {
    e.preventDefault()
    openMenuFromKeyboard()
  }
}

/* ---------------- 手势状态机接线 ---------------- */

function pointerSample(e: PointerEvent): PointerSample {
  return {
    pointerId: e.pointerId,
    pointerType: e.pointerType,
    button: e.button,
    x: e.clientX,
    y: e.clientY,
  }
}

function pointerTypeName(t: string): string {
  return t === 'touch' ? '触屏' : t === 'pen' ? '触控笔' : '鼠标'
}

const machine = new StampGestureMachine({
  longPressMs: () => desk.longPressMs,
  moveSlop: () => 12,
  hitOption: (x, y) => hitOptionAt(x, y),
  isWithinKeepRegion: (x, y) => withinKeepRegion(x, y),
  onPressStart: (s) => {
    lastTapGestureId = s.id
    addLog(desk, {
      stationId: props.stationId,
      stationLabel: stationLabel.value,
      kind: 'press-start',
      tone: 'trace',
      gestureId: s.id,
      message: `${pointerTypeName(s.pointerType)}按下（手势 #${s.id}），长按时长阈值 ${desk.longPressMs}ms`,
    })
  },
  onLongPress: (s) => {
    openMenu('gesture')
    addLog(desk, {
      stationId: props.stationId,
      stationLabel: stationLabel.value,
      kind: 'longpress-open',
      tone: 'pick',
      gestureId: s.id,
      sealId: sealId.value,
      sealName: seal.value.name,
      message: `按住达到 ${desk.longPressMs}ms，章名选择出现（手势 #${s.id}）；此时不会盖章`,
    })
    buzz(14)
  },
  onHighlight: (id) => {
    highlightId.value = id
  },
  onPick: (id, s) => {
    chooseSeal(id, 'drag', s.id)
  },
  onMenuStay: (s) => {
    menuMode.value = 'tap'
    addLog(desk, {
      stationId: props.stationId,
      stationLabel: stationLabel.value,
      kind: 'menu-stay',
      tone: 'trace',
      gestureId: s.id,
      message: '长按后在按钮/面板区域松手，选择保留，可继续点选章名',
    })
  },
  onCancel: (reason: CancelReason, s) => {
    const text =
      reason === 'cancel-outside'
        ? '拖出规定范围后松手'
        : reason === 'pointer-cancel'
          ? '指针被取消（浏览器接管滚动/一指被取消）'
          : '页面失去焦点'
    closeMenuAndFocus()
    addLog(desk, {
      stationId: props.stationId,
      stationLabel: stationLabel.value,
      kind: 'cancel-pick',
      tone: 'cancel',
      gestureId: s.id,
      message: `选择关闭且未选章：${text}；本次手势不产生印章`,
    })
  },
  onAbort: (reason: AbortReason, s) => {
    const text =
      reason === 'abort-move'
        ? '按住后移动超过容差，判定为滚动/滑出，长按计时取消'
        : reason === 'pointer-cancel'
          ? '指针被取消（滚动接管或该指被取消）'
          : '页面失去焦点，手势收口'
    addLog(desk, {
      stationId: props.stationId,
      stationLabel: stationLabel.value,
      kind: 'abort-gesture',
      tone: 'cancel',
      gestureId: s.id,
      message: `${text}；滚动可继续，不会盖上多余的章`,
    })
  },
  onTapRelease: (s) => {
    lastTapGestureId = s.id
  },
})

function onPointerDown(e: PointerEvent): void {
  machine.down(pointerSample(e))
}

/**
 * 触摸移动的原生拦截（仅在长按已触发、选择进入手势拖拽模式后）：
 * 此时后续拖动是「拖到章名上松手选定」，阻止浏览器把它当成页面滚动接管；
 * 长按阈值之前一律不拦截 —— 用户按住后立刻滑动仍会正常滚动，
 * 状态机靠位移容差取消长按计时（见 StampGestureMachine.move）。
 * 鼠标 / 触控笔不经过 TouchEvent，不受影响。
 */
function onTouchMove(e: TouchEvent): void {
  if (machine.phase === 'menu') e.preventDefault()
}
function onWinPointerMove(e: PointerEvent): void {
  machine.move(pointerSample(e))
}
function onWinPointerUp(e: PointerEvent): void {
  machine.up(pointerSample(e))
}
function onWinPointerCancel(e: PointerEvent): void {
  machine.cancel(pointerSample(e))
}
function onWinBlur(): void {
  machine.blur()
}
function onVisibilityChange(): void {
  if (document.visibilityState === 'hidden') machine.blur()
}

/** 捕获阶段统一吞掉手势尾巴上的兼容 click（无论松手点在哪） */
function onDocClickCapture(e: MouseEvent): void {
  const ctx = machine.guard.consume()
  if (ctx !== null) {
    e.stopPropagation()
    e.preventDefault()
    addLog(desk, {
      stationId: props.stationId,
      stationLabel: stationLabel.value,
      kind: 'click-suppressed',
      tone: 'trace',
      gestureId: ctx,
      message: `吞掉手势 #${ctx} 尾巴上的兼容 click —— 这正是手机上「长按开选择 + 单击盖章」双触发的来源`,
    })
  }
}

/** 菜单打开时，点到组件外部 → 取消 */
function onDocPointerDown(e: PointerEvent): void {
  if (!menuOpen.value) return
  const target = e.target as Node | null
  if (rootRef.value && target && !rootRef.value.contains(target)) {
    cancelWithLog('点击面板外部')
  }
}

/** 键盘在菜单任意位置都可用 Esc / 方向键 */
function onWindowKeydown(e: KeyboardEvent): void {
  if (!menuOpen.value) return
  if (e.key === 'Escape') {
    e.preventDefault()
    cancelWithLog('键盘 Esc')
    return
  }
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault()
    const items = menuRef.value?.querySelectorAll<HTMLElement>('[data-seal-option]')
    if (!items || items.length === 0) return
    const arr = Array.from(items)
    const active = document.activeElement as HTMLElement | null
    const idx = active ? arr.indexOf(active) : -1
    const nextIdx =
      e.key === 'ArrowDown' ? (idx + 1 + arr.length) % arr.length : (idx <= 0 ? arr.length - 1 : idx - 1)
    const next = arr[nextIdx]
    next.focus({ preventScroll: true })
    highlightId.value = next.dataset.sealId ?? null
  }
  if (e.key === 'Home') {
    e.preventDefault()
    focusOption(SEALS[0].id)
  }
  if (e.key === 'End') {
    e.preventDefault()
    focusOption(SEALS[SEALS.length - 1].id)
  }
}

/** 同时只允许一个组件的面板打开 */
function onMenuOpenBus(e: Event): void {
  const detail = (e as CustomEvent<{ uid: string }>).detail
  if (detail?.uid !== uid && menuOpen.value) {
    closeMenuAndFocus()
  }
}

function onReposition(): void {
  if (menuOpen.value) placeMenu()
}

onMounted(() => {
  // 非 passive 才能在长按拖拽选章时阻止原生滚动接管
  mainRef.value?.addEventListener('touchmove', onTouchMove, { passive: false })
  window.addEventListener('pointermove', onWinPointerMove, { passive: true })
  window.addEventListener('pointerup', onWinPointerUp)
  window.addEventListener('pointercancel', onWinPointerCancel)
  window.addEventListener('blur', onWinBlur)
  document.addEventListener('visibilitychange', onVisibilityChange)
  document.addEventListener('click', onDocClickCapture, true)
  document.addEventListener('pointerdown', onDocPointerDown)
  window.addEventListener('keydown', onWindowKeydown)
  window.addEventListener('resize', onReposition)
  window.addEventListener('scroll', onReposition, true)
  window.addEventListener('stamp:menu-open', onMenuOpenBus as EventListener)
})

onBeforeUnmount(() => {
  mainRef.value?.removeEventListener('touchmove', onTouchMove)
  window.removeEventListener('pointermove', onWinPointerMove)
  window.removeEventListener('pointerup', onWinPointerUp)
  window.removeEventListener('pointercancel', onWinPointerCancel)
  window.removeEventListener('blur', onWinBlur)
  document.removeEventListener('visibilitychange', onVisibilityChange)
  document.removeEventListener('click', onDocClickCapture, true)
  document.removeEventListener('pointerdown', onDocPointerDown)
  window.removeEventListener('keydown', onWindowKeydown)
  window.removeEventListener('resize', onReposition)
  window.removeEventListener('scroll', onReposition, true)
  window.removeEventListener('stamp:menu-open', onMenuOpenBus as EventListener)
  if (pulseTimer) clearTimeout(pulseTimer)
  machine.dispose()
})

const mainAriaLabel = computed(
  () =>
    `盖章按钮（${stationLabel.value}），当前章名「${seal.value.name}」。` +
    `单击或按回车盖一枚章；按住 ${desk.longPressMs} 毫秒打开章名选择，` +
    `也可按 Alt 加向下方向键或按旁边的章名按钮打开选择。`,
)
</script>

<template>
  <div
    ref="rootRef"
    class="stamp-control"
    :class="{ 'stamp-control--compact': compact, 'is-menu-open': menuOpen }"
    :data-station-id="stationId"
    :data-menu-open="menuOpen ? 'true' : 'false'"
    :data-uid="uid"
  >
    <div class="stamp-control__row">
      <button
        ref="mainRef"
        type="button"
        class="stamp-main"
        :class="{ 'is-pulsing': pulse }"
        data-role="main"
        :aria-haspopup="'menu'"
        :aria-expanded="menuOpen"
        :aria-label="mainAriaLabel"
        :title="`单击盖「${seal.name}」；按住 ${desk.longPressMs}ms 选章；键盘 Enter 盖章，Alt+↓ 选章`"
        @pointerdown="onPointerDown"
        @click="onPrimaryClick"
        @keydown="onMainKeydown"
        @contextmenu.prevent
      >
        <span v-if="code" class="stamp-main__code" aria-hidden="true">{{ code }}</span>
        <SealMark :seal="seal" :size="compact ? 30 : 50" />
        <span v-if="!compact" class="stamp-main__text">
          <span class="stamp-main__title">盖章</span>
          <span class="stamp-main__seal">当前章名 · {{ seal.name }}</span>
        </span>
      </button>

      <button
        type="button"
        class="stamp-menu-btn"
        :class="{ 'stamp-menu-btn--mini': compact }"
        data-role="menu-trigger"
        aria-label="打开章名选择（也可在主按钮上长按或按 Alt+向下箭头）"
        aria-haspopup="menu"
        :aria-expanded="menuOpen"
        title="选择章名"
        @click="openMenuFromKeyboard"
      >
        <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
          <path d="M3 6l5 5 5-5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" />
        </svg>
      </button>
    </div>

    <Transition name="menu-pop">
      <div
        v-if="menuOpen"
        ref="menuRef"
        class="stamp-picker"
        role="menu"
        aria-label="选择章名"
        :style="{ top: `${menuPos.top}px`, left: `${menuPos.left}px`, width: `${menuPos.width}px` }"
        data-role="menu"
      >
        <div class="stamp-picker__head">
          <span class="stamp-picker__title">选择章名</span>
          <span class="stamp-picker__mode">{{ menuMode === 'gesture' ? '拖动到章名上松手' : '点按选择 · ↑↓ 切换' }}</span>
        </div>
        <div class="stamp-picker__list">
          <button
            v-for="s in SEALS"
            :key="s.id"
            :ref="setOptionRef(s.id)"
            type="button"
            role="menuitemradio"
            class="stamp-option"
            :class="{ 'is-highlight': highlightId === s.id, 'is-current': sealId === s.id }"
            :data-seal-id="s.id"
            data-seal-option
            :aria-checked="sealId === s.id"
            @click="onOptionClick($event, s.id)"
            @pointerenter="highlightId = s.id"
          >
            <SealMark :seal="s" :size="compact ? 30 : 38" />
            <span class="stamp-option__text">
              <span class="stamp-option__name">{{ s.name }}</span>
              <span class="stamp-option__hint">{{ s.hint }}</span>
            </span>
            <span v-if="sealId === s.id" class="stamp-option__current">当前</span>
          </button>
        </div>
        <div class="stamp-picker__foot">
          <button type="button" class="stamp-picker__cancel" @click="onCancelButton">
            取消（Esc）
          </button>
        </div>
      </div>
    </Transition>
  </div>
</template>

<style scoped>
.stamp-control {
  position: relative;
  display: inline-flex;
  flex-direction: column;
  align-items: stretch;
  min-width: 0;
}

.stamp-control__row {
  display: flex;
  align-items: stretch;
  gap: 6px;
}

.stamp-main {
  position: relative;
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 12px 16px;
  border: 2px solid var(--ink-border, #8a5a44);
  border-radius: 16px;
  background: linear-gradient(180deg, #fffdf8 0%, #f6ecdd 100%);
  color: #4a2f22;
  font: inherit;
  font-weight: 700;
  cursor: pointer;
  user-select: none;
  -webkit-user-select: none;
  -webkit-touch-callout: none;
  /* 关键：允许浏览器原生滚动手势，长按期间的滑动才能滚动页面 */
  touch-action: manipulation;
  box-shadow: 0 3px 0 rgba(138, 90, 68, 0.35), 0 8px 18px rgba(80, 50, 30, 0.12);
  transition: transform 0.08s ease, box-shadow 0.12s ease, border-color 0.15s ease;
  -webkit-tap-highlight-color: transparent;
  min-height: 64px;
}

.stamp-main:hover {
  border-color: #6f4430;
}

.stamp-main:active {
  transform: translateY(2px);
  box-shadow: 0 1px 0 rgba(138, 90, 68, 0.35), 0 3px 8px rgba(80, 50, 30, 0.12);
}

.stamp-main:focus-visible,
.stamp-menu-btn:focus-visible,
.stamp-option:focus-visible,
.stamp-picker__cancel:focus-visible {
  outline: 3px solid rgba(37, 99, 235, 0.55);
  outline-offset: 2px;
}

.stamp-main.is-pulsing .seal-mark {
  animation: stamp-press 0.28s ease-out;
}

@keyframes stamp-press {
  0% { transform: scale(1); }
  40% { transform: scale(0.82) rotate(var(--pulse-rot, 0deg)); }
  100% { transform: scale(1); }
}

.stamp-main__text {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 2px;
  line-height: 1.25;
}

.stamp-main__title {
  font-size: 18px;
  letter-spacing: 0.12em;
}

.stamp-main__seal {
  font-size: 12px;
  font-weight: 600;
  color: #8a5a44;
}

.stamp-menu-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 40px;
  border: 2px solid var(--ink-border, #8a5a44);
  border-radius: 14px;
  background: #f1e4d2;
  color: #6f4430;
  cursor: pointer;
  transition: background 0.15s ease, transform 0.08s ease;
  -webkit-tap-highlight-color: transparent;
  touch-action: manipulation;
}

.stamp-menu-btn:hover {
  background: #e7d3ba;
}

.stamp-menu-btn:active {
  transform: scale(0.94);
}

/* 密集形态 */
.stamp-control--compact {
  width: 100%;
}

.stamp-control--compact .stamp-control__row {
  gap: 3px;
  width: 100%;
}

.stamp-control--compact .stamp-main {
  flex: 1 1 auto;
  justify-content: center;
  min-height: 52px;
  padding: 4px;
  border-radius: 12px;
  gap: 0;
}

.stamp-control--compact .stamp-main__code {
  position: absolute;
  top: 2px;
  left: 5px;
  font-size: 9px;
  font-weight: 800;
  color: rgba(74, 47, 34, 0.55);
  letter-spacing: 0.02em;
  pointer-events: none;
}

.stamp-menu-btn--mini {
  width: 22px;
  border-width: 1.5px;
  border-radius: 8px;
  flex: none;
}

.stamp-menu-btn--mini svg {
  width: 11px;
  height: 11px;
}

/* ---------------- 选择面板（fixed 定位，避免被密网格裁切） ---------------- */

.stamp-picker {
  position: fixed;
  z-index: 1000;
  max-height: min(62vh, 460px);
  display: flex;
  flex-direction: column;
  background: #fffdf7;
  border: 1.5px solid #d9c3a8;
  border-radius: 16px;
  box-shadow: 0 18px 48px rgba(60, 38, 20, 0.28), 0 2px 8px rgba(60, 38, 20, 0.12);
  overflow: hidden;
  color: #4a2f22;
}

.stamp-picker__head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
  padding: 10px 14px 8px;
  border-bottom: 1px dashed #e0cdb2;
  background: linear-gradient(180deg, #fbf2e4, #f7ead6);
}

.stamp-picker__title {
  font-size: 14px;
  font-weight: 800;
  letter-spacing: 0.1em;
}

.stamp-picker__mode {
  font-size: 11px;
  color: #9a7150;
  white-space: nowrap;
}

.stamp-picker__list {
  overflow-y: auto;
  padding: 6px;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.stamp-option {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  padding: 7px 10px;
  border: 1.5px solid transparent;
  border-radius: 12px;
  background: transparent;
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;
  transition: background 0.1s ease, border-color 0.1s ease, transform 0.08s ease;
  touch-action: manipulation;
}

.stamp-option:hover,
.stamp-option.is-highlight {
  background: #f6e7d2;
  border-color: #d8b98f;
}

.stamp-option.is-current {
  background: #fdf3e3;
  border-color: #e3c49a;
}

.stamp-option:active {
  transform: scale(0.99);
}

.stamp-option__text {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
  flex: 1;
}

.stamp-option__name {
  font-size: 15px;
  font-weight: 800;
  letter-spacing: 0.08em;
}

.stamp-option__hint {
  font-size: 11.5px;
  color: #9a7150;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.stamp-option__current {
  flex: none;
  font-size: 10.5px;
  font-weight: 800;
  color: #fff;
  background: #b07a45;
  border-radius: 999px;
  padding: 2px 8px;
  letter-spacing: 0.1em;
}

.stamp-picker__foot {
  padding: 6px 8px 8px;
  border-top: 1px dashed #e0cdb2;
}

.stamp-picker__cancel {
  width: 100%;
  padding: 8px;
  border: 1.5px solid #d9c3a8;
  border-radius: 10px;
  background: #f3e7d5;
  color: #7a5236;
  font: inherit;
  font-size: 13px;
  font-weight: 700;
  cursor: pointer;
}

.stamp-picker__cancel:hover {
  background: #ecd9bf;
}

.menu-pop-enter-active,
.menu-pop-leave-active {
  transition: opacity 0.14s ease, transform 0.14s ease;
}

.menu-pop-enter-from,
.menu-pop-leave-to {
  opacity: 0;
  transform: translateY(6px) scale(0.98);
}

@media (prefers-reduced-motion: reduce) {
  .stamp-main.is-pulsing .seal-mark {
    animation: none;
  }
  .menu-pop-enter-active,
  .menu-pop-leave-active {
    transition: none;
  }
}
</style>
