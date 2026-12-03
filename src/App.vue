<script setup lang="ts">
import { onBeforeUnmount, onMounted } from 'vue'
import { RouterLink, RouterView } from 'vue-router'
import { audition } from './audio/manager'
import PlayerDock from './components/PlayerDock.vue'

const navItems = [
  { name: 'home', to: '/', label: '课程首页' },
  { name: 'words', to: '/words', label: '词语课' },
  { name: 'sentences', to: '/sentences', label: '例句课' },
  { name: 'drill', to: '/drill', label: '本地演练' }
]

/**
 * 全局键盘：
 * - Space / K：播放/暂停当前选中条目。焦点在按钮/链接上时交给原生激活，
 *   避免一次按键触发两次切换；
 * - 输入控件内不拦截。
 * 列表内的 ↑/↓ 切换由各课程页的 useListKeyboard 处理。
 */
function onGlobalKeydown(e: KeyboardEvent): void {
  if (audition.state.closed) return
  if (e.metaKey || e.ctrlKey || e.altKey) return

  const target = e.target
  const isElement = target instanceof HTMLElement
  const tag = isElement ? target.tagName : ''
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (isElement && target.isContentEditable)) return

  const onInteractive = isElement && !!target.closest('button, a, [role="button"]')

  if (e.code === 'Space' || e.key === ' ') {
    if (onInteractive) return // 原生按钮的 Space 激活会触发其 click
    const id = audition.state.activeId
    if (id) {
      e.preventDefault()
      audition.primaryAction(id)
    }
    return
  }

  if (e.key === 'k' || e.key === 'K') {
    const id = audition.state.activeId
    if (id) {
      e.preventDefault()
      audition.primaryAction(id)
    }
  }
}

onMounted(() => window.addEventListener('keydown', onGlobalKeydown))
onBeforeUnmount(() => window.removeEventListener('keydown', onGlobalKeydown))
</script>

<template>
  <div class="app-shell">
    <header class="site-header">
      <div class="site-header__inner">
        <RouterLink to="/" class="brand" aria-label="语听工坊首页">
          <span class="brand-mark" aria-hidden="true">
            <svg viewBox="0 0 24 24" width="22" height="22">
              <path d="M4 10v4h3.5L13 18.5v-13L7.5 10H4Z" fill="currentColor" />
              <path d="M15.5 9a4 4 0 0 1 0 6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" />
              <path d="M18 6.5a7.5 7.5 0 0 1 0 11" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" opacity="0.55" />
            </svg>
          </span>
          <span class="brand-text">
            <strong>语听工坊</strong>
            <small>Vue 3 + TypeScript 可复用试听控件</small>
          </span>
        </RouterLink>

        <nav v-if="!audition.state.closed" class="site-nav" aria-label="课程导航">
          <RouterLink
            v-for="item in navItems"
            :key="item.name"
            :to="item.to"
            class="nav-link"
            exact-active-class="nav-link--active"
          >
            {{ item.label }}
          </RouterLink>
        </nav>

        <button
          v-if="!audition.state.closed"
          type="button"
          class="exit-btn"
          @click="audition.closeCourse()"
        >
          退出课程
        </button>
      </div>
    </header>

    <main class="app-main" :class="{ 'app-main--dock': !!audition.state.activeId && !audition.state.closed }">
      <!-- 退出课程后的关闭屏：管理器已停声并清除全部倒计时 / 晚到加载 -->
      <section v-if="audition.state.closed" class="closed-screen card" aria-labelledby="closed-title">
        <div class="closed-screen__icon" aria-hidden="true">
          <svg viewBox="0 0 24 24" width="40" height="40">
            <circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="2" />
            <path d="M9 9l6 6M15 9l-6 6" stroke="currentColor" stroke-width="2" stroke-linecap="round" />
          </svg>
        </div>
        <h1 id="closed-title">课程已关闭</h1>
        <p>
          所有播放已停止，播放倒计时、队列自动跳转和尚未返回的慢加载都已取消或失效，
          不会再有新声音响起。
        </p>
        <button type="button" class="btn btn--primary" @click="audition.reopenCourse()">
          重新进入课程
        </button>
      </section>

      <RouterView v-else />
    </main>

    <footer class="site-footer">
      <p>
        本地课程示例 · 声音全部由 Web Audio 程序合成（小样音），无麦克风、无外部音频文件 ·
        状态与竞态逻辑见 <code>src/audio/manager.ts</code>
      </p>
    </footer>

    <PlayerDock v-if="!audition.state.closed" />
  </div>
</template>
