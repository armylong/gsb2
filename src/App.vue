<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'
import PageScroll from './pages/PageScroll.vue'
import PageDense from './pages/PageDense.vue'

type PageKey = 'scroll' | 'dense'

const page = ref<PageKey>('scroll')

function readHash(): PageKey {
  return window.location.hash.replace('#/', '') === 'dense' ? 'dense' : 'scroll'
}

function syncFromHash(): void {
  page.value = readHash()
}

function go(target: PageKey): void {
  if (page.value === target) return
  window.location.hash = `/${target}`
  // hashchange 会触发 syncFromHash；兜底直接切
  page.value = target
  window.scrollTo({ top: 0 })
}

onMounted(() => {
  syncFromHash()
  if (!window.location.hash) window.location.hash = '/scroll'
  window.addEventListener('hashchange', syncFromHash)
})

onBeforeUnmount(() => {
  window.removeEventListener('hashchange', syncFromHash)
})
</script>

<template>
  <div class="app-shell">
    <header class="app-header">
      <div class="app-header__inner">
        <div class="brand">
          <span class="brand__seal" aria-hidden="true">印</span>
          <div class="brand__text">
            <h1>双手势印章练习场</h1>
            <p>Vue 3 + TypeScript · Pointer Events 统一触屏 / 鼠标 / 触控笔</p>
          </div>
        </div>
        <nav class="page-tabs" role="tablist" aria-label="练习页切换">
          <button
            type="button"
            role="tab"
            class="page-tab"
            :class="{ 'page-tab--active': page === 'scroll' }"
            :aria-selected="page === 'scroll'"
            data-testid="tab-scroll"
            @click="go('scroll')"
          >
            <span class="page-tab__idx">01</span>
            纵向滚动页
            <span class="page-tab__meta">单按钮深度教学</span>
          </button>
          <button
            type="button"
            role="tab"
            class="page-tab"
            :class="{ 'page-tab--active': page === 'dense' }"
            :aria-selected="page === 'dense'"
            data-testid="tab-dense"
            @click="go('dense')"
          >
            <span class="page-tab__idx">02</span>
            密集按钮页
            <span class="page-tab__meta">24 颗同款组件</span>
          </button>
        </nav>
      </div>
    </header>

    <main class="app-main">
      <PageScroll v-if="page === 'scroll'" />
      <PageDense v-else />
    </main>

    <footer class="app-footer">
      <p>
        练习要点：一次手势只生效一项 —— 短按走 click 盖章；长按过阈值才开选择，并吞掉尾巴上的兼容 click；
        滚动 / 滑出 / pointercancel / 失焦一律中止且不补章。所有触发都在「操作记录」和对账条里可核对。
      </p>
    </footer>
  </div>
</template>

<style scoped>
.app-shell {
  min-height: 100vh;
  display: flex;
  flex-direction: column;
}

.app-header {
  position: sticky;
  top: 0;
  z-index: 100;
  background: rgba(250, 244, 232, 0.92);
  backdrop-filter: blur(10px);
  border-bottom: 1px solid #e0cdb2;
}

.app-header__inner {
  max-width: 1280px;
  margin: 0 auto;
  padding: 12px 20px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  flex-wrap: wrap;
}

.brand {
  display: flex;
  align-items: center;
  gap: 12px;
}

.brand__seal {
  width: 46px;
  height: 46px;
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-family: 'Songti SC', 'SimSun', serif;
  font-size: 24px;
  font-weight: 900;
  color: #fff;
  background: #c0392b;
  border: 2.5px solid #922b21;
  border-radius: 10px;
  transform: rotate(-6deg);
  box-shadow: 0 3px 0 rgba(146, 43, 33, 0.4);
}

.brand__text h1 {
  margin: 0;
  font-size: 19px;
  font-weight: 900;
  color: #4a2f22;
  letter-spacing: 0.04em;
}

.brand__text p {
  margin: 2px 0 0;
  font-size: 12px;
  color: #8a6a4c;
}

.page-tabs {
  display: flex;
  gap: 8px;
}

.page-tab {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 1px;
  font: inherit;
  text-align: left;
  padding: 8px 16px;
  border-radius: 14px;
  border: 2px solid #d9c3a8;
  background: #fffdf7;
  color: #6f4430;
  cursor: pointer;
  transition: all 0.15s ease;
  min-width: 168px;
}

.page-tab:hover {
  border-color: #b07a45;
}

.page-tab--active {
  background: #6f4430;
  border-color: #6f4430;
  color: #fff8ec;
  box-shadow: 0 4px 14px rgba(111, 68, 48, 0.35);
}

.page-tab__idx {
  font-size: 10.5px;
  font-weight: 900;
  letter-spacing: 0.18em;
  opacity: 0.7;
}

.page-tab:not(.page-tab--active) .page-tab__meta {
  color: #a08464;
}

.page-tab__meta {
  font-size: 11px;
  opacity: 0.85;
}

.app-main {
  flex: 1;
  width: 100%;
  max-width: 1280px;
  margin: 0 auto;
  padding: 20px;
  box-sizing: border-box;
}

.app-footer {
  border-top: 1px solid #e0cdb2;
  background: #f3e8d5;
}

.app-footer p {
  max-width: 1280px;
  margin: 0 auto;
  padding: 16px 20px;
  font-size: 12.5px;
  line-height: 1.8;
  color: #7a5c40;
}

@media (max-width: 720px) {
  .app-header__inner {
    padding: 10px 14px;
  }
  .brand__text h1 {
    font-size: 16px;
  }
  .brand__text p {
    font-size: 11px;
  }
  .page-tabs {
    width: 100%;
  }
  .page-tab {
    flex: 1;
    min-width: 0;
    padding: 8px 12px;
  }
  .page-tab__meta {
    display: none;
  }
  .app-main {
    padding: 14px;
  }
}
</style>
