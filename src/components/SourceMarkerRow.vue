<script setup lang="ts">
import { computed, nextTick, ref, shallowRef, useId, watch } from 'vue'
import type { SourceMarker } from '../types'
import { useResponsiveMarkers } from '../composables/useResponsiveMarkers'

const props = withDefaults(
  defineProps<{
    markers: SourceMarker[]
    /** 已选来源 id，v-model 绑定 */
    modelValue: string[]
    /** 调试信息（当前可用宽度、可见数量等） */
    debug?: boolean
    /** 播报文案里用于区分两排的名字 */
    rowName?: string
  }>(),
  {
    debug: false,
    rowName: '本排',
  },
)

const emit = defineEmits<{
  'update:modelValue': [ids: string[]]
}>()

const rootRef = shallowRef<HTMLElement | null>(null)
const measureRef = shallowRef<HTMLElement | null>(null)
const overflowBtnRef = shallowRef<HTMLElement | null>(null)
const liveRef = shallowRef<HTMLElement | null>(null)

const { visibleMarkers, hiddenMarkers, hasOverflow, availWidth, gapPx } =
  useResponsiveMarkers({
    markers: computed(() => props.markers),
    selectedIds: computed(() => props.modelValue),
    rootRef,
    measureRef,
  })

const uid = useId()
const menuId = `more-sources-${uid}`

const open = ref(false)
/** 当前被键盘/点击聚焦过的标记 id，重排后靠它找回目标 */
const focusedId = ref<string | null>(null)
/** 焦点上次所在位置是否在展开菜单内，用于判断是否发生了位置迁移 */
const focusedInMenu = ref(false)
/** 菜单内 roving tabindex 指向的项 */
const menuTabId = ref<string | null>(null)

const isSelected = (id: string): boolean => props.modelValue.includes(id)
const activeHiddenCount = computed(
  () => hiddenMarkers.value.filter((m) => isSelected(m.id)).length,
)
const labelOf = (id: string): string =>
  props.markers.find((m) => m.id === id)?.label ?? id

const announce = (text: string): void => {
  if (!liveRef.value) return
  liveRef.value.textContent = ''
  // 清空后再赋值，保证连续两次相同文案也能被读屏重新播报
  window.requestAnimationFrame(() => {
    if (liveRef.value) liveRef.value.textContent = text
  })
}

const toggle = (id: string): void => {
  const next = new Set(props.modelValue)
  if (next.has(id)) {
    next.delete(id)
  } else {
    next.add(id)
  }
  emit('update:modelValue', [...next])
}

/* ---------------- 展开 / 收起 ---------------- */

const focusMenuItem = async (id: string): Promise<void> => {
  menuTabId.value = id
  await nextTick()
  rootRef.value
    ?.querySelector<HTMLElement>(`.marker-row__menu [data-mid="${CSS.escape(id)}"]`)
    ?.focus()
}

const openMenu = async (): Promise<void> => {
  if (!hiddenMarkers.value.length) return
  open.value = true
  const retained =
    focusedId.value && hiddenMarkers.value.some((m) => m.id === focusedId.value)
      ? (focusedId.value as string)
      : hiddenMarkers.value[0].id
  await focusMenuItem(retained)
}

const closeMenu = (): void => {
  open.value = false
}

const toggleMenu = (): void => {
  if (open.value) {
    closeMenu()
  } else {
    void openMenu()
  }
}

const onOverflowKeydown = (event: KeyboardEvent): void => {
  if (event.key === 'ArrowDown' || event.key === 'ArrowRight') {
    event.preventDefault()
    if (!open.value) void openMenu()
    else void focusMenuItem(menuTabId.value ?? hiddenMarkers.value[0]?.id ?? '')
  }
}

const onMenuKeydown = async (event: KeyboardEvent): Promise<void> => {
  const items = hiddenMarkers.value
  if (!items.length) return
  const currentId = (document.activeElement as HTMLElement | null)?.dataset.mid
  const index = items.findIndex((m) => m.id === currentId)
  let nextIndex = index
  switch (event.key) {
    case 'ArrowDown':
    case 'ArrowRight':
      nextIndex = (index + 1) % items.length
      break
    case 'ArrowUp':
    case 'ArrowLeft':
      nextIndex = (index - 1 + items.length) % items.length
      break
    case 'Home':
      nextIndex = 0
      break
    case 'End':
      nextIndex = items.length - 1
      break
    case 'Escape':
      event.preventDefault()
      closeMenu()
      overflowBtnRef.value?.focus()
      announce('已收起更多来源，焦点回到入口按钮')
      return
    case 'Enter':
    case ' ':
      // menuitemcheckbox 角色下原生 button 的 Enter/Space 激活会被抑制，需显式处理
      event.preventDefault()
      if (currentId) toggle(currentId)
      return
    default:
      return
  }
  event.preventDefault()
  await focusMenuItem(items[nextIndex].id)
}

/* ---------------- 焦点跟踪与重排恢复 ---------------- */

const onChipFocus = (id: string, insideMenu: boolean): void => {
  focusedId.value = id
  focusedInMenu.value = insideMenu
  if (insideMenu) menuTabId.value = id
}

const onOverflowFocus = (): void => {
  // 焦点落在入口上不算“正在操作某个标记”，保留 focusedId 以备重排恢复
}

const queryInline = (id: string): HTMLElement | null =>
  rootRef.value?.querySelector<HTMLElement>(
    `.marker-row__visible [data-mid="${CSS.escape(id)}"]`,
  ) ?? null

const queryInMenu = (id: string): HTMLElement | null =>
  rootRef.value?.querySelector<HTMLElement>(
    `.marker-row__menu [data-mid="${CSS.escape(id)}"]`,
  ) ?? null

/**
 * 布局重排后（拖窄面板、字体变大、文案变长都会触发），
 * 在 DOM 更新完成后把焦点送回原标记，并播报它的新位置。
 * 若原标记被收进菜单而菜单处于关闭状态，则自动展开菜单承接焦点，
 * 保证“正用键盘读这个标记”的操作在重排后可以继续。
 */
watch(
  [visibleMarkers, hiddenMarkers],
  async () => {
    const id = focusedId.value
    if (!id) return
    const stillExists = props.markers.some((m) => m.id === id)

    if (!stillExists) {
      focusedId.value = null
      if (open.value) {
        overflowBtnRef.value?.focus()
        announce(`${props.rowName}：该来源已从数据中移除，焦点移到“更多来源”入口`)
      } else {
        announce(`${props.rowName}：该来源已从数据中移除`)
      }
      return
    }

    const inlineEl = queryInline(id)
    let menuEl = queryInMenu(id)
    const movedIntoMenu = !inlineEl && hiddenMarkers.value.some((m) => m.id === id)

    // 焦点标记被收进尚未打开的菜单：自动展开，等菜单 DOM 渲染后再取元素
    if (movedIntoMenu && !menuEl && !open.value) {
      open.value = true
      menuTabId.value = id
      await nextTick()
      menuEl = queryInMenu(id)
    }

    const target = inlineEl ?? menuEl
    const nowInMenu = !inlineEl && !!menuEl

    if (target && target !== document.activeElement) {
      target.focus()
      if (nowInMenu) menuTabId.value = id
      announce(
        `${props.rowName}：来源“${labelOf(id)}”已${
          nowInMenu ? '收入更多来源入口并展开菜单' : '放回标记行'
        }，焦点仍在该来源上，可继续用方向键操作`,
      )
    } else if (target && focusedInMenu.value !== nowInMenu) {
      announce(
        `${props.rowName}：来源“${labelOf(id)}”已${
          nowInMenu ? '收入更多来源入口' : '放回标记行'
        }，焦点仍在该来源上`,
      )
    } else if (!target) {
      overflowBtnRef.value?.focus()
      announce(`${props.rowName}：标记已重排，焦点移到“更多来源”入口`)
    }
    focusedInMenu.value = nowInMenu
  },
  { flush: 'post' },
)

// 菜单只通过入口按钮、Escape 或“收纳项清空”关闭；
// 不监听组件外点击，避免操作另一排时打断本排的展开状态（两排独立）。
watch(hiddenMarkers, (list) => {
  if (open.value && list.length === 0) {
    open.value = false
    return
  }
  if (open.value && (!menuTabId.value || !list.some((m) => m.id === menuTabId.value))) {
    menuTabId.value = list[0]?.id ?? null
  }
})

const debugText = computed(
  () =>
    `可用宽 ${Math.round(availWidth.value)}px · 间距 ${gapPx.value}px · 可见 ${visibleMarkers.value.length}/${props.markers.length} · 收纳 ${hiddenMarkers.value.length}`,
)
</script>

<template>
  <div ref="rootRef" class="marker-row" :class="{ 'marker-row--open': open }">
    <div class="marker-row__visible">
      <button
        v-for="marker in visibleMarkers"
        :key="marker.id"
        type="button"
        class="source-chip"
        :class="{ 'is-selected': isSelected(marker.id) }"
        :aria-pressed="isSelected(marker.id)"
        :data-mid="marker.id"
        @click="toggle(marker.id)"
        @focus="onChipFocus(marker.id, false)"
      >
        <span class="source-chip__label">{{ marker.label }}</span>
        <span v-if="marker.badge" class="source-chip__badge">{{ marker.badge }}</span>
      </button>

      <button
        v-if="hasOverflow"
        ref="overflowBtnRef"
        type="button"
        class="source-chip source-chip--overflow"
        :class="{ 'is-open': open, 'has-active': activeHiddenCount > 0 }"
        data-overflow-btn
        :aria-expanded="open"
        aria-haspopup="menu"
        :aria-controls="menuId"
        :title="activeHiddenCount ? `有 ${activeHiddenCount} 个已选来源在入口内` : '更多来源'"
        @click="toggleMenu"
        @keydown="onOverflowKeydown"
        @focus="onOverflowFocus"
      >
        <span class="source-chip__count">+{{ hiddenMarkers.length }}</span>
        <span class="source-chip__more-label">更多来源</span>
        <span
          v-if="activeHiddenCount"
          class="source-chip__active-dot"
          :aria-label="`入口内有 ${activeHiddenCount} 个已选来源`"
        ></span>
      </button>
    </div>

    <div
      v-if="open && hasOverflow"
      :id="menuId"
      class="marker-row__menu"
      role="menu"
      aria-label="更多来源"
      @keydown="onMenuKeydown"
    >
      <button
        v-for="marker in hiddenMarkers"
        :key="marker.id"
        type="button"
        role="menuitemcheckbox"
        :aria-checked="isSelected(marker.id)"
        class="source-chip source-chip--menu"
        :class="{ 'is-selected': isSelected(marker.id) }"
        :data-mid="marker.id"
        :tabindex="marker.id === menuTabId ? 0 : -1"
        @click="toggle(marker.id)"
        @focus="onChipFocus(marker.id, true)"
      >
        <span class="source-chip__label">{{ marker.label }}</span>
        <span v-if="marker.badge" class="source-chip__badge">{{ marker.badge }}</span>
        <span class="source-chip__check" aria-hidden="true">✓</span>
      </button>
    </div>

    <!-- 离屏测量层：渲染全量标记与 1..N 个“+N”入口，仅供读取真实宽度 -->
    <div ref="measureRef" class="marker-row__measure" aria-hidden="true">
      <button
        v-for="marker in markers"
        :key="`m-${marker.id}`"
        type="button"
        class="source-chip"
        :class="{ 'is-selected': isSelected(marker.id) }"
        :data-mid="marker.id"
        tabindex="-1"
      >
        <span class="source-chip__label">{{ marker.label }}</span>
        <span v-if="marker.badge" class="source-chip__badge">{{ marker.badge }}</span>
      </button>
      <button
        v-for="count in markers.length"
        :key="`o-${count}`"
        type="button"
        class="source-chip source-chip--overflow"
        :data-overflow="count"
        tabindex="-1"
      >
        <span class="source-chip__count">+{{ count }}</span>
        <span class="source-chip__more-label">更多来源</span>
      </button>
    </div>

    <span ref="liveRef" class="visually-hidden" role="status" aria-live="polite"></span>

    <p v-if="debug" class="marker-row__debug">{{ debugText }}</p>
  </div>
</template>

<style scoped>
.marker-row {
  position: relative;
  min-width: 0;
  --marker-gap: 8px;
}

.marker-row__visible {
  display: flex;
  flex-wrap: nowrap;
  align-items: center;
  gap: var(--marker-gap);
  min-width: 0;
}

.source-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex: 0 0 auto;
  padding: 2px 8px;
  border: 1px solid var(--border, #cbd5e1);
  border-radius: 999px;
  background: #fff;
  color: #334155;
  font-size: 0.8rem;
  line-height: 1.5;
  white-space: nowrap;
  cursor: pointer;
  transition:
    background-color 0.15s ease,
    border-color 0.15s ease,
    color 0.15s ease;
}

.source-chip:hover {
  border-color: var(--accent, #2563eb);
  color: var(--accent, #2563eb);
}

.source-chip:focus-visible {
  outline: 2px solid var(--accent, #2563eb);
  outline-offset: 2px;
}

.source-chip.is-selected {
  background: var(--accent-soft, #dbeafe);
  border-color: var(--accent, #2563eb);
  color: var(--accent-strong, #1d4ed8);
  font-weight: 600;
}

.source-chip__badge {
  font-size: 0.7rem;
  padding: 0 5px;
  border-radius: 999px;
  background: #f1f5f9;
  color: #64748b;
}

.source-chip.is-selected .source-chip__badge {
  background: #fff;
  color: var(--accent-strong, #1d4ed8);
}

.source-chip--overflow {
  position: relative;
}

.source-chip--overflow.is-open {
  background: #eff6ff;
  border-color: var(--accent, #2563eb);
}

.source-chip__active-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--accent, #2563eb);
}

.source-chip__check {
  display: none;
  font-weight: 700;
}

.source-chip--menu.is-selected .source-chip__check {
  display: inline;
}

.marker-row__menu {
  position: absolute;
  z-index: 30;
  top: calc(100% + 6px);
  right: 0;
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 6px;
  min-width: 11em;
  max-width: min(22em, 80vw);
  padding: 8px;
  border: 1px solid var(--border, #cbd5e1);
  border-radius: 10px;
  background: #fff;
  box-shadow: 0 12px 32px rgba(15, 23, 42, 0.18);
}

.marker-row__measure {
  position: absolute;
  top: 0;
  left: 0;
  display: flex;
  flex-wrap: nowrap;
  align-items: center;
  gap: var(--marker-gap);
  visibility: hidden;
  pointer-events: none;
  white-space: nowrap;
}

.marker-row__debug {
  margin: 4px 0 0;
  font-size: 0.72rem;
  color: #94a3b8;
  font-variant-numeric: tabular-nums;
}

.visually-hidden {
  position: absolute;
  width: 1px;
  height: 1px;
  margin: -1px;
  padding: 0;
  overflow: hidden;
  clip: rect(0 0 0 0);
  white-space: nowrap;
  border: 0;
}
</style>
