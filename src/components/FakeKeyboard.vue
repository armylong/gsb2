<script setup lang="ts">
/**
 * FakeKeyboard —— 普通桌面浏览器里的“软键盘”模拟器。
 * 它是舞台屏幕内的绝对定位元素，高度等于实验台选择的键盘占位（经舞台高度钳制），
 * 视觉上模仿 iOS 软键盘；按键仅作展示（pointer-events: none），
 * 真正的键盘弹起/收起由实验台状态驱动 BottomSheet 的 --kb-inset。
 */
import { computed } from 'vue'
import { effectiveKbHeight, lab } from '../lab/labStore'

const kbHeight = computed(() => effectiveKbHeight())

const rows: string[][] = [
  ['q', 'w', 'e', 'r', 't', 'y', 'u', 'i', 'o', 'p'],
  ['a', 's', 'd', 'f', 'g', 'h', 'j', 'k', 'l'],
  ['shift', 'z', 'x', 'c', 'v', 'b', 'n', 'm', 'back'],
]
</script>

<template>
  <div
    v-if="kbHeight > 0"
    class="fake-kb"
    :class="{ 'fake-kb--compact': kbHeight < 230 }"
    :style="{ height: `${kbHeight}px` }"
    role="img"
    :aria-label="`模拟软键盘，占用屏幕下方 ${kbHeight} 像素`"
  >
    <div class="fake-kb__bar">
      <span class="fake-kb__tag">
        <svg viewBox="0 0 24 24" width="13" height="13" aria-hidden="true">
          <rect x="2" y="6" width="20" height="12" rx="2.5" fill="none" stroke="currentColor" stroke-width="1.8" />
          <path d="M6 10h.01M10 10h.01M14 10h.01M18 10h.01M7 14h10" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" />
        </svg>
        软键盘模拟 · 占位 {{ kbHeight }}px
        <span v-if="lab.kbFollowFocus" class="fake-kb__follow">聚焦输入自动弹起</span>
      </span>
      <button
        type="button"
        class="fake-kb__hide"
        data-testid="fake-kb-hide"
        aria-label="收起模拟键盘"
        @click="lab.kbHeight = 0"
      >
        收起
        <svg viewBox="0 0 24 24" width="13" height="13" aria-hidden="true">
          <path d="M6 9l6 6 6-6" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" />
        </svg>
      </button>
    </div>
    <div class="fake-kb__keys">
      <div v-for="(row, rowIndex) in rows" :key="rowIndex" class="fake-kb__row">
        <span
          v-for="key in row"
          :key="key"
          class="fake-key"
          :class="{
            'fake-key--wide': key === 'shift' || key === 'back',
            'fake-key--action': key === 'back',
          }"
        >
          <template v-if="key === 'shift'">⇧</template>
          <template v-else-if="key === 'back'">
            <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
              <path
                d="M21 5H9.5L3 12l6.5 7H21a1 1 0 001-1V6a1 1 0 00-1-1zM12 9l6 6m0-6l-6 6"
                fill="none"
                stroke="currentColor"
                stroke-width="1.7"
                stroke-linecap="round"
                stroke-linejoin="round"
              />
            </svg>
          </template>
          <template v-else>{{ key }}</template>
        </span>
      </div>
      <div class="fake-kb__row fake-kb__row--bottom">
        <span class="fake-key fake-key--wide fake-key--mod">123</span>
        <span class="fake-key fake-key--mod">🌐</span>
        <span class="fake-key fake-key--space">空格</span>
        <span class="fake-key fake-key--wide fake-key--return">换行</span>
      </div>
    </div>
  </div>
</template>

<style scoped>
.fake-kb {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  z-index: 60;
  display: flex;
  flex-direction: column;
  background: linear-gradient(180deg, #d3d8e2 0%, #c6ccda 100%);
  border-top: 1px solid #aab2c4;
  box-shadow: 0 -6px 20px rgba(16, 24, 40, 0.12);
  transition: height 0.2s cubic-bezier(0.22, 0.61, 0.36, 1);
  user-select: none;
}

.fake-kb__bar {
  flex: none;
  height: 30px;
  padding: 0 10px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  color: #475467;
  font-size: 11px;
  font-weight: 600;
}

.fake-kb__tag {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.fake-kb__follow {
  color: #2563eb;
  font-weight: 500;
}

.fake-kb__hide {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 2px;
  border: none;
  background: rgba(255, 255, 255, 0.7);
  color: #344054;
  font-size: 11px;
  font-weight: 600;
  padding: 3px 8px;
  border-radius: 999px;
  cursor: pointer;
}

.fake-kb__hide:hover {
  background: #ffffff;
}

.fake-kb__keys {
  flex: 1;
  min-height: 0;
  padding: 4px 6px 8px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.fake-kb__row {
  flex: 1;
  min-height: 0;
  display: flex;
  justify-content: center;
  gap: 5px;
}

.fake-kb__row--bottom {
  flex: 0 0 auto;
  height: 40px;
}

.fake-key {
  pointer-events: none;
  flex: 1 1 0;
  max-width: 42px;
  min-width: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  background: #ffffff;
  border-radius: 6px;
  box-shadow: 0 1px 0 rgba(16, 24, 40, 0.28);
  color: #1d2939;
  font-size: 15px;
  font-weight: 500;
}

.fake-key--wide {
  flex: 1.6 1 0;
  max-width: 64px;
  font-size: 13px;
  background: #b8bfd0;
}

.fake-key--action {
  background: #b8bfd0;
}

.fake-key--mod {
  background: #b8bfd0;
  font-size: 13px;
}

.fake-key--space {
  flex: 5 1 0;
  max-width: none;
  font-size: 12px;
  color: #667085;
}

.fake-key--return {
  background: #2f6bff;
  color: #ffffff;
}

@media (max-height: 520px) {
  .fake-kb__bar {
    height: 24px;
  }
  .fake-kb__keys {
    padding: 2px 6px 5px;
    gap: 4px;
  }
  .fake-kb__row--bottom {
    height: 32px;
  }
  .fake-key {
    font-size: 13px;
    border-radius: 5px;
  }
}

/* 横屏 / 矮舞台下键盘被钳制到较小高度时的紧凑排布 */
.fake-kb--compact .fake-kb__bar {
  height: 22px;
  font-size: 10px;
}

.fake-kb--compact .fake-kb__keys {
  padding: 2px 5px 5px;
  gap: 3px;
}

.fake-kb--compact .fake-kb__row {
  gap: 4px;
}

.fake-kb--compact .fake-kb__row--bottom {
  height: 28px;
}

.fake-kb--compact .fake-key {
  font-size: 12px;
  border-radius: 5px;
}
</style>
