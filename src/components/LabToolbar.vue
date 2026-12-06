<script setup lang="ts">
import { RouterLink, useRoute } from 'vue-router'
import {
  KEYBOARD_OPTIONS,
  VIEWPORT_PRESETS,
  lab,
  requestReset,
  type ViewportPreset,
} from '../lab/labStore'

const route = useRoute()
const presets = Object.entries(VIEWPORT_PRESETS) as Array<[ViewportPreset, { label: string }]>

function selectPreset(preset: ViewportPreset): void {
  lab.preset = preset
  if (preset === 'desktop') lab.rotated = false
}

function toggleRotate(): void {
  if (lab.preset === 'desktop') return
  lab.rotated = !lab.rotated
}

function resetAll(): void {
  requestReset()
}
</script>

<template>
  <header class="lab-toolbar">
    <div class="tb-brand">
      <span class="tb-logo" aria-hidden="true">
        <svg viewBox="0 0 32 32" width="20" height="20">
          <rect x="3" y="6" width="26" height="20" rx="5" fill="white" fill-opacity="0.16" />
          <rect x="7" y="11" width="18" height="3" rx="1.5" fill="white" />
          <rect x="7" y="17" width="12" height="3" rx="1.5" fill="#93c5fd" />
        </svg>
      </span>
      <div class="tb-brand-text">
        <strong>底部弹层键盘实验室</strong>
        <span>Vue 3 · TypeScript · BottomSheet</span>
      </div>
    </div>

    <nav class="tb-nav" aria-label="示例页">
      <RouterLink to="/" class="tb-link" data-testid="nav-home" :class="{ 'is-active': route.name === 'home' }">
        说明
      </RouterLink>
      <RouterLink to="/short" class="tb-link" data-testid="nav-short" :class="{ 'is-active': route.name === 'short' }">
        短表单
      </RouterLink>
      <RouterLink to="/long" class="tb-link" data-testid="nav-long" :class="{ 'is-active': route.name === 'long' }">
        长表单
      </RouterLink>
    </nav>

    <div class="tb-groups">
      <div class="tb-group" role="group" aria-label="模拟视口宽度">
        <span class="tb-group-label">视口</span>
        <div class="segmented">
          <button
            v-for="[key, meta] in presets"
            :key="key"
            type="button"
            class="seg-btn"
            :class="{ 'is-active': lab.preset === key }"
            :data-testid="`preset-${key}`"
            :aria-pressed="lab.preset === key"
            @click="selectPreset(key)"
          >
            {{ meta.label }}
          </button>
        </div>
      </div>

      <button
        type="button"
        class="tb-icon-btn"
        data-testid="rotate"
        :class="{ 'is-active': lab.rotated }"
        :disabled="lab.preset === 'desktop'"
        :aria-pressed="lab.rotated"
        title="模拟转屏（横屏）"
        @click="toggleRotate"
      >
        <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true">
          <path
            d="M4 9V5a1 1 0 011-1h13a1 1 0 011 1v14a1 1 0 01-1 1h-4M4 9l3-3M4 9l3 3M20 15v4a1 1 0 01-1 1H6a1 1 0 01-1-1v-6"
            fill="none"
            stroke="currentColor"
            stroke-width="1.8"
            stroke-linecap="round"
            stroke-linejoin="round"
          />
        </svg>
        转屏
      </button>

      <div class="tb-group" role="group" aria-label="模拟软键盘高度">
        <span class="tb-group-label">软键盘</span>
        <div class="segmented">
          <button
            v-for="option in KEYBOARD_OPTIONS"
            :key="option.value"
            type="button"
            class="seg-btn"
            :class="{ 'is-active': lab.kbHeight === option.value }"
            :data-testid="option.testId"
            :aria-pressed="lab.kbHeight === option.value"
            @click="lab.kbHeight = option.value"
          >
            {{ option.label }}
          </button>
        </div>
      </div>

      <button
        type="button"
        class="tb-switch"
        role="switch"
        data-testid="follow-focus"
        :aria-checked="lab.kbFollowFocus"
        @click="lab.kbFollowFocus = !lab.kbFollowFocus"
      >
        <span class="tb-switch-track" :class="{ 'is-on': lab.kbFollowFocus }"><span class="tb-switch-thumb" /></span>
        聚焦联动
      </button>

      <button type="button" class="tb-reset" data-testid="reset-all" @click="resetAll">
        <svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true">
          <path
            d="M3 12a9 9 0 109-9 9 9 0 00-6.7 3M3 4v5h5"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            stroke-linejoin="round"
          />
        </svg>
        重新开始
      </button>
    </div>
  </header>
</template>

<style scoped>
.lab-toolbar {
  flex: none;
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px 14px;
  padding: 9px 16px;
  background: linear-gradient(180deg, #111a2e 0%, #0b1220 100%);
  border-bottom: 1px solid #1f2a44;
  color: #e6ebf5;
  z-index: 100;
}

.tb-brand {
  display: flex;
  align-items: center;
  gap: 10px;
  flex: none;
}

.tb-logo {
  width: 34px;
  height: 34px;
  border-radius: 10px;
  background: linear-gradient(135deg, #2f6bff, #1d4ed8);
  display: flex;
  align-items: center;
  justify-content: center;
  box-shadow: 0 6px 16px rgba(47, 107, 255, 0.4);
}

.tb-brand-text {
  display: flex;
  flex-direction: column;
  line-height: 1.25;
}

.tb-brand-text strong {
  font-size: 14px;
  font-weight: 700;
  letter-spacing: 0.01em;
}

.tb-brand-text span {
  font-size: 10.5px;
  color: #8b98b5;
  font-weight: 500;
}

.tb-nav {
  display: inline-flex;
  gap: 4px;
  padding: 3px;
  border-radius: 11px;
  background: rgba(255, 255, 255, 0.06);
  border: 1px solid rgba(255, 255, 255, 0.08);
  flex: none;
}

.tb-link {
  padding: 6px 14px;
  border-radius: 8px;
  font-size: 13px;
  font-weight: 600;
  color: #b6c2dc;
  text-decoration: none;
  transition: background 0.15s ease, color 0.15s ease;
  white-space: nowrap;
}

.tb-link:hover {
  color: #ffffff;
  background: rgba(255, 255, 255, 0.08);
}

.tb-link.is-active {
  background: #ffffff;
  color: #0b1220;
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.25);
}

.tb-groups {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px 12px;
  margin-left: auto;
}

.tb-group {
  display: inline-flex;
  align-items: center;
  gap: 7px;
}

.tb-group-label {
  font-size: 11px;
  font-weight: 600;
  color: #8b98b5;
  white-space: nowrap;
}

.segmented {
  display: inline-flex;
  padding: 2px;
  gap: 2px;
  border-radius: 9px;
  background: rgba(255, 255, 255, 0.07);
  border: 1px solid rgba(255, 255, 255, 0.09);
}

.seg-btn {
  border: none;
  background: transparent;
  color: #b6c2dc;
  font-size: 12px;
  font-weight: 600;
  padding: 5px 10px;
  border-radius: 7px;
  cursor: pointer;
  white-space: nowrap;
  transition: background 0.15s ease, color 0.15s ease;
}

.seg-btn:hover {
  color: #ffffff;
}

.seg-btn.is-active {
  background: #2f6bff;
  color: #ffffff;
  box-shadow: 0 2px 8px rgba(47, 107, 255, 0.45);
}

.tb-icon-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 32px;
  padding: 0 11px;
  border-radius: 9px;
  border: 1px solid rgba(255, 255, 255, 0.12);
  background: rgba(255, 255, 255, 0.06);
  color: #cdd7ee;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  transition: background 0.15s ease, color 0.15s ease;
}

.tb-icon-btn:hover:not(:disabled) {
  background: rgba(255, 255, 255, 0.12);
  color: #ffffff;
}

.tb-icon-btn.is-active {
  background: #2f6bff;
  border-color: #2f6bff;
  color: #ffffff;
}

.tb-icon-btn:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}

.tb-switch {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  border: none;
  background: transparent;
  color: #cdd7ee;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  padding: 4px 2px;
}

.tb-switch-track {
  width: 34px;
  height: 19px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.18);
  position: relative;
  transition: background 0.18s ease;
  flex: none;
}

.tb-switch-track.is-on {
  background: #2f6bff;
}

.tb-switch-thumb {
  position: absolute;
  top: 2px;
  left: 2px;
  width: 15px;
  height: 15px;
  border-radius: 999px;
  background: #ffffff;
  transition: transform 0.18s cubic-bezier(0.32, 0.72, 0, 1);
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.3);
}

.tb-switch-track.is-on .tb-switch-thumb {
  transform: translateX(15px);
}

.tb-reset {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 32px;
  padding: 0 13px;
  border-radius: 9px;
  border: 1px solid rgba(248, 113, 113, 0.5);
  background: rgba(217, 45, 32, 0.16);
  color: #fca5a5;
  font-size: 12.5px;
  font-weight: 700;
  cursor: pointer;
  transition: background 0.15s ease, color 0.15s ease;
}

.tb-reset:hover {
  background: #d92d20;
  border-color: #d92d20;
  color: #ffffff;
}

@media (max-width: 720px) {
  .lab-toolbar {
    padding: 8px 10px;
  }
  .tb-brand-text span {
    display: none;
  }
  .tb-groups {
    margin-left: 0;
    width: 100%;
  }
}
</style>
