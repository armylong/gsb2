<script setup lang="ts">
import { nextTick, ref, useId, watch, onBeforeUnmount } from 'vue'
import {
  isTopLayer,
  nextLayerId,
  registerLayer,
  syncInert,
  unregisterLayer,
} from '../lib/dialogStack'
import { lockPageScroll, unlockPageScroll } from '../lib/scrollLock'
import { getFocusable, restoreFocus } from '../lib/focus'

const props = withDefaults(
  defineProps<{
    /** 受控开关: 由父组件持有, 因此主框里已录入的文字不会因子框开关而丢失 */
    open: boolean
    title: string
    /** 演示提示区里展示的层类型名 */
    kind?: string
    /**
     * 关闭前拦截(如未保存改动确认)。
     * 返回 false 则取消本次关闭, 对话框保持打开。
     */
    beforeClose?: () => boolean | Promise<boolean>
    /** 关闭后优先回到的入口元素; 入口被收掉时改用 restoreFallback */
    restoreEntry?: HTMLElement | null
    /** 入口消失后, 当前表单里还能继续操作的落点 */
    restoreFallback?: HTMLElement | null
  }>(),
  {
    kind: '对话框',
    beforeClose: undefined,
    restoreEntry: null,
    restoreFallback: null,
  },
)

const emit = defineEmits<{
  /** 唯一的关闭出口: Esc、遮罩点击、右上角叉都走这里 */
  close: []
}>()

/**
 * 供父组件以编程方式关闭(如确认框选择「放弃」后)。
 * 走与 Esc 相同的出口并释放重入锁, 避免直接改 open 导致 closing 卡死。
 */
function forceClose(): void {
  closing = false
  emit('close')
}

defineExpose({ forceClose })

const panelRef = ref<HTMLElement | null>(null)
const titleId = useId()

/** 必须是 ref: 模板里 :data-dialog-layer 依赖它做属性 patch */
const layerId = ref(-1)
let opener: HTMLElement | null = null
/**
 * 层代次令牌。每次打开 +1, 关闭流程捕获自己打开时的代次:
 * 即使 post watcher 在同一 flush 里以任意顺序执行 setup/teardown,
 * 上一轮的异步收尾也不会污染新一轮(代次已变)。
 */
let generation = 0
/** 当前这一轮是否已有关闭流程在进行 */
let closing = false

watch(
  () => props.open,
  (open) => {
    if (open) setupLayer()
    else teardownLayer()
  },
  { flush: 'post' },
)

onBeforeUnmount(() => {
  if (layerId.value !== -1) teardownLayer()
})

function setupLayer(): void {
  const id = nextLayerId()
  layerId.value = id
  // 新一轮打开: 代次推进, 上一轮任何在途的关闭流程即刻失效
  generation += 1
  closing = false
  // 最先上锁并捕获滚动位置: 后续 registerLayer 打 inert、面板挂载、
  // 聚焦等都可能触发浏览器滚动复位, 必须在它们之前把阅读位置存下来
  lockPageScroll()
  // 在焦点被搬进对话框之前, 先记住触发按钮, 兜底还原用
  opener =
    document.activeElement instanceof HTMLElement ? document.activeElement : null
  registerLayer({ id, title: props.title, kind: props.kind })
  // 捕获阶段全局委托: 不依赖事件是否正好从面板内冒泡上来,
  // 由栈顶对话框统一接管 Esc 与 Tab, 避免 Teleport 重挂载竞态导致按键丢失
  document.addEventListener('keydown', onKeydown, true)
  // 聚焦与 inert 纠正等面板真正挂载后由 panelRef 的 watcher 处理
}

/**
 * 面板激活: 纠正 inert 并把焦点搬进对话框。
 * 同时 watch 面板引用与 open: 关闭再重开时 Teleport 可能复用同一元素引用,
 * 只 watch panelRef 会因引用未变而漏触发, 导致焦点留在 body、键盘事件无人接管。
 * 跨帧等 :data-dialog-layer 属性 patch 落定后再操作, 最多重试 8 帧。
 */
watch(
  [panelRef, () => props.open],
  ([panel, open]) => {
    if (!panel || !open || layerId.value === -1) return
    let attempt = 0
    const tryActivate = () => {
      const id = layerId.value
      if (id === -1 || !props.open) return
      const bound = Number(panel.dataset.dialogLayer)
      if (bound !== id && attempt < 7) {
        attempt += 1
        requestAnimationFrame(tryActivate)
        return
      }
      syncInert()
      focusInitial()
      if (!panel.contains(document.activeElement) && attempt < 7) {
        attempt += 1
        requestAnimationFrame(tryActivate)
      }
    }
    requestAnimationFrame(tryActivate)
  },
  { flush: 'post' },
)

function teardownLayer(): void {
  // 代次推进: 让任何在途的异步关闭流程恢复时发现自己已过期
  generation += 1
  document.removeEventListener('keydown', onKeydown, true)

  const id = layerId.value
  const entry = props.restoreEntry
  const fallback = props.restoreFallback
  const savedOpener = opener

  // 两种互斥时序在这里汇合:
  // - 入口保留: 必须在本面板被置 inert 之前聚焦(否则浏览器拒绝)
  // - 入口被 v-if 收掉: 由调用方(如 OrderDialog)在 DOM 更新后显式聚焦兜底元素
  // 这里跨帧重试约 200ms, 覆盖普通关闭时 inert 解除较晚的情况。
  let attempt = 0
  const tryRestore = () => {
    if (restoreFocus(entry, fallback, savedOpener)) return
    if (attempt < 12) {
      attempt += 1
      requestAnimationFrame(tryRestore)
    }
  }
  tryRestore()

  unregisterLayer(id)
  unlockPageScroll()
  layerId.value = -1
  closing = false
}

function focusInitial(): void {
  const panel = panelRef.value
  if (!panel) return
  const auto = panel.querySelector<HTMLElement>('[data-autofocus]')
  if (auto) {
    auto.focus({ preventScroll: true })
    return
  }
  const list = getFocusable(panel)
  ;(list[0] ?? panel).focus({ preventScroll: true })
}

/**
 * 所有关闭意图的唯一入口。
 * 重入保护保证「连着按 Esc」只处理当前这一次:
 * 异步 beforeClose 期间 closing=true, 后续按键全部忽略。
 * 代次令牌保证: 关闭期间若对话框被重开(代次变化), 旧流程恢复后立即作废,
 * 不会把新一轮的 closing 误清掉。
 */
async function requestClose(): Promise<void> {
  if (closing) return
  const gen = generation
  if (props.beforeClose) {
    closing = true
    try {
      const allowed = await props.beforeClose()
      // 等待期间对话框已被关闭并重开: 本次流程作废, 不要碰新一轮的状态
      if (gen !== generation) return
      if (!allowed) {
        closing = false
        return
      }
    } catch {
      if (gen === generation) closing = false
      return
    }
  }
  emit('close')
  // 父组件也可以选择不关: 若 open 仍为 true 且代次未变, 放开重入锁
  await nextTick()
  if (gen === generation && props.open) closing = false
}

function onKeydown(e: KeyboardEvent): void {
  // 捕获阶段每层都会收到; 非栈顶直接放行, 由栈顶那层统一处理
  if (!isTopLayer(layerId.value)) {
    return
  }

  if (e.key === 'Escape') {
    // 按住 Esc 会产生 repeat 事件, 只认第一次按下, 避免一次手势连关多层
    if (e.repeat) {
      e.preventDefault()
      e.stopPropagation()
      return
    }
    e.preventDefault()
    e.stopPropagation()
    void requestClose()
    return
  }

  if (e.key !== 'Tab') return

  const panel = panelRef.value
  if (!panel) return
  const list = getFocusable(panel)
  if (list.length === 0) {
    e.preventDefault()
    return
  }
  const first = list[0]
  const last = list[list.length - 1]
  const active = document.activeElement

  // Shift+Tab 在首元素 -> 绕到末尾; Tab 在末元素 -> 绕回开头
  if (e.shiftKey && (active === first || !panel.contains(active))) {
    e.preventDefault()
    last.focus()
  } else if (!e.shiftKey && active === last) {
    e.preventDefault()
    first.focus()
  }
}

/** 只在点遮罩空白处时关闭, 点面板内部不处理 */
function onOverlayPointerDown(e: PointerEvent): void {
  if (e.target === e.currentTarget) void requestClose()
}
</script>

<template>
  <Teleport to="body">
    <div
      v-if="open"
      class="dlg-overlay"
      @pointerdown="onOverlayPointerDown"
    >
      <section
        ref="panelRef"
        :data-dialog-layer="layerId"
        :aria-labelledby="titleId"
        aria-modal="true"
        role="dialog"
        tabindex="-1"
        class="dlg-panel"
      >
        <header class="dlg-header">
          <h2 :id="titleId" class="dlg-title">{{ title }}</h2>
          <button
            type="button"
            class="dlg-close-x"
            aria-label="关闭对话框"
            @click="requestClose()"
          >
            ×
          </button>
        </header>
        <div class="dlg-body">
          <slot />
        </div>
        <footer v-if="$slots.footer" class="dlg-footer">
          <slot name="footer" />
        </footer>
      </section>
    </div>
  </Teleport>
</template>
