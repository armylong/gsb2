<script setup lang="ts">
import { ref } from 'vue'
import PlaygroundPane from './components/PlaygroundPane.vue'
import type { LayerConfigs } from './types'

// 跨台复制配置用的剪贴板：只复制配置，绝不复制对方的记录
const clipboard = ref<{ value: LayerConfigs | null }>({ value: null })

interface Toast {
  id: number
  pane: string
  message: string
}
const toasts = ref<Toast[]>([])
let toastSeq = 0

function pushToast(pane: string, message: string): void {
  toastSeq += 1
  const id = toastSeq
  toasts.value = [...toasts.value, { id, pane, message }].slice(-5)
  window.setTimeout(() => {
    toasts.value = toasts.value.filter((t) => t.id !== id)
  }, 4200)
}

const globalResetKey = ref(0)
function globalReset(): void {
  globalResetKey.value += 1
  pushToast('全局', '两台演练台均已恢复起始样例')
}
</script>

<template>
  <div class="app">
    <header class="app-head">
      <h1>DOM 事件演练台</h1>
      <p class="subtitle">
        用可动手修改的配置，把「点收藏却连卡片一起打开」讲清楚：捕获 / 冒泡、
        <code>once</code>、<code>preventDefault</code>、<code>stopPropagation</code>、
        键盘激活、组件 <code>emit</code> 与默认动作。
      </p>
      <div class="head-actions" data-ui>
        <button type="button" class="btn-mini btn-reset" @click="globalReset">
          ↺ 两台一起恢复起始样例
        </button>
      </div>
      <ol class="how-to">
        <li>① 在下方任一台点卡片 / 收藏 / 链接，看操作记录里的传播路径与执行顺序</li>
        <li>② 改层配置（先收到后处理、只收一次、拦默认动作、阻止传递）后再点，对比差异</li>
        <li>③ 用 Tab 聚焦按钮后按 Enter / Space，对比指针与键盘的激活结果</li>
        <li>④ 定住 A 台配置，在 B 台换一层处理，用「重演」复现同一操作</li>
        <li>⑤ 把卡片移走再放回，验证 <code>once</code> 耗尽的监听会怎样；随时可恢复起始样例</li>
      </ol>
    </header>

    <main class="panes" :key="globalResetKey">
      <PlaygroundPane
        pane-id="A"
        title="演练台 A"
        :clipboard="clipboard"
        @toast="(m: string) => pushToast('A', m)"
      />
      <PlaygroundPane
        pane-id="B"
        title="演练台 B"
        :clipboard="clipboard"
        @toast="(m: string) => pushToast('B', m)"
      />
    </main>

    <div class="toast-stack" data-ui>
      <transition-group name="toast">
        <div v-for="t in toasts" :key="t.id" class="toast">
          <span class="toast-pane">{{ t.pane }}</span>
          <span>{{ t.message }}</span>
        </div>
      </transition-group>
    </div>
  </div>
</template>
