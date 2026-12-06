<script setup lang="ts">
/**
 * LabStage —— 模拟“设备屏幕”的舞台。
 * 内部 .stage-screen 是一个 position:relative + overflow:hidden 的坐标系：
 *   .stage-scroll  背景示例页（独立滚动容器，弹层打开时被锁定）
 *   <router-view/>
 *   FakeKeyboard   模拟软键盘（绝对定位贴底）
 *   StageToast     舞台内提示
 * BottomSheet 通过 stageScreenEl  Teleport 到 .stage-screen，
 * 因此弹层、键盘、转屏都共享同一套像素坐标系。
 */
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import FakeKeyboard from './FakeKeyboard.vue'
import StageToast from './StageToast.vue'
import { AUTO_KEYBOARD_HEIGHT, VIEWPORT_PRESETS, lab } from '../lab/labStore'
import { stageScreenEl, stageScrollerEl } from '../lab/stageContext'

const route = useRoute()
const hostRef = ref<HTMLElement | null>(null)
const screenRef = ref<HTMLElement | null>(null)
const scrollerRef = ref<HTMLElement | null>(null)

// 宽度取自舞台区（flex 分配，尺寸稳定）；高度取自工作区可视框，
// 避免“测量设备框 → 设备框按测量值收缩”的反馈环。
const areaW = ref(390)
const areaH = ref(700)
let resizeObserver: ResizeObserver | null = null

const isPhone = computed(() => lab.preset !== 'desktop')

/**  nominal 档位尺寸，按稳定的可用空间钳制，保证整个设备框在工作区里可见。 */
const screenSize = computed(() => {
  const base = VIEWPORT_PRESETS[lab.preset]
  const swapped = lab.rotated && isPhone.value
  const nominalW = swapped ? base.height : base.width
  const nominalH = swapped ? base.width : base.height
  const frameExtraW = isPhone.value ? 22 : 0
  const frameExtraH = isPhone.value ? 22 : 42 // 桌面档含浏览器地址栏
  const w = Math.round(Math.max(260, Math.min(nominalW, areaW.value - frameExtraW - 6)))
  const h = Math.round(Math.max(300, Math.min(nominalH, areaH.value - frameExtraH - 6)))
  return { w, h }
})

const frameStyle = computed(() => ({
  width: `${screenSize.value.w + (isPhone.value ? 22 : 0)}px`,
  height: `${screenSize.value.h + (isPhone.value ? 22 : 42)}px`,
}))

const screenStyle = computed(() => ({
  width: `${screenSize.value.w}px`,
  height: `${screenSize.value.h}px`,
}))

const addressPath = computed(() => `lab.local${route.fullPath.startsWith('/') ? route.fullPath : `/${route.fullPath}`}`)

function onStageFocusIn(event: FocusEvent): void {
  if (!lab.kbFollowFocus) return
  const target = event.target
  if (!(target instanceof HTMLElement)) return
  if (!target.closest('.sheet-panel')) return
  if (!target.matches('input, textarea, select')) return
  // 仅在键盘收起时自动弹起；用户手动选择的键盘档位保持不变
  if (lab.kbHeight === 0) lab.kbHeight = AUTO_KEYBOARD_HEIGHT
}

onMounted(() => {
  stageScreenEl.value = screenRef.value
  stageScrollerEl.value = scrollerRef.value

  const stageArea = hostRef.value?.parentElement ?? null
  const workspace = (hostRef.value?.closest('.workspace') as HTMLElement | null) ?? null

  const measureOnce = (): void => {
    if (stageArea) areaW.value = stageArea.clientWidth
    if (workspace) {
      const styles = getComputedStyle(workspace)
      const padY = parseFloat(styles.paddingTop) + parseFloat(styles.paddingBottom)
      areaH.value = workspace.clientHeight - padY
    }
  }
  measureOnce()

  resizeObserver = new ResizeObserver((entries) => {
    for (const entry of entries) {
      const rect = entry.contentRect
      if (entry.target === stageArea) areaW.value = rect.width
      if (entry.target === workspace) areaH.value = rect.height
    }
  })
  if (stageArea) resizeObserver.observe(stageArea)
  if (workspace) resizeObserver.observe(workspace)

  screenRef.value?.addEventListener('focusin', onStageFocusIn, true)
  // 初始同步一次尺寸
  lab.screenSize = { ...screenSize.value }
})

watch(screenSize, (size) => {
  lab.screenSize = { ...size }
})

onBeforeUnmount(() => {
  resizeObserver?.disconnect()
  screenRef.value?.removeEventListener('focusin', onStageFocusIn, true)
  stageScreenEl.value = null
  stageScrollerEl.value = null
})
</script>

<template>
  <div ref="hostRef" class="stage-host">
    <div class="device-frame" :class="isPhone ? 'device-frame--phone' : 'device-frame--desktop'" :style="frameStyle">
      <div v-if="!isPhone" class="browser-chrome">
        <span class="browser-dots" aria-hidden="true">
          <i class="dot dot--red" /><i class="dot dot--yellow" /><i class="dot dot--green" />
        </span>
        <div class="browser-address">
          <svg viewBox="0 0 24 24" width="11" height="11" aria-hidden="true">
            <rect x="5" y="10" width="14" height="10" rx="2" fill="none" stroke="currentColor" stroke-width="2" />
            <path d="M8 10V7a4 4 0 018 0v3" fill="none" stroke="currentColor" stroke-width="2" />
          </svg>
          <span>{{ addressPath }}</span>
        </div>
        <span class="browser-size">{{ screenSize.w }}×{{ screenSize.h }}</span>
      </div>

      <div ref="screenRef" class="stage-screen" :style="screenStyle">
        <div ref="scrollerRef" class="stage-scroll">
          <router-view />
        </div>
        <FakeKeyboard />
        <StageToast />
      </div>

      <div v-if="isPhone" class="phone-notch" aria-hidden="true" />
    </div>
  </div>
</template>

<style scoped>
.stage-host {
  width: 100%;
  min-height: 100%;
  display: flex;
  justify-content: center;
  align-items: flex-start;
}

.device-frame {
  position: relative;
  flex: none;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.device-frame--phone {
  padding: 11px;
  border-radius: 46px;
  background: linear-gradient(150deg, #3b4356 0%, #141a28 55%, #0b0f19 100%);
  box-shadow:
    0 34px 90px rgba(16, 24, 40, 0.38),
    0 6px 20px rgba(16, 24, 40, 0.25),
    inset 0 0 0 2px #2a3142;
}

.device-frame--desktop {
  border-radius: 14px;
  border: 1px solid #d8deea;
  background: #ffffff;
  box-shadow:
    0 24px 60px rgba(16, 24, 40, 0.18),
    0 4px 14px rgba(16, 24, 40, 0.08);
}

.browser-chrome {
  flex: none;
  height: 42px;
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 0 12px;
  background: #f2f4f8;
  border-bottom: 1px solid #e2e6ef;
}

.browser-dots {
  display: inline-flex;
  gap: 6px;
}

.dot {
  width: 11px;
  height: 11px;
  border-radius: 999px;
  display: inline-block;
}

.dot--red {
  background: #ff5f57;
}

.dot--yellow {
  background: #febc2e;
}

.dot--green {
  background: #28c840;
}

.browser-address {
  flex: 1;
  min-width: 0;
  height: 26px;
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 0 12px;
  border-radius: 999px;
  background: #ffffff;
  border: 1px solid #e2e6ef;
  color: #667085;
  font-size: 11.5px;
  overflow: hidden;
  white-space: nowrap;
}

.browser-address span {
  overflow: hidden;
  text-overflow: ellipsis;
}

.browser-size {
  flex: none;
  font-size: 10.5px;
  font-weight: 600;
  color: #98a2b3;
  font-variant-numeric: tabular-nums;
}

.stage-screen {
  position: relative;
  overflow: hidden;
  background: #f4f6fb;
}

.device-frame--phone .stage-screen {
  border-radius: 36px;
}

.stage-scroll {
  position: absolute;
  inset: 0;
  overflow-y: auto;
  overflow-x: hidden;
  -webkit-overflow-scrolling: touch;
  scrollbar-width: thin;
}

.phone-notch {
  position: absolute;
  top: 11px;
  left: 50%;
  transform: translateX(-50%);
  width: 118px;
  height: 22px;
  background: #0b0f19;
  border-radius: 0 0 16px 16px;
  z-index: 90;
  pointer-events: none;
}

@media (max-width: 560px) {
  .phone-notch {
    width: 84px;
    height: 18px;
  }
}
</style>
