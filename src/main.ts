import { createApp } from 'vue'
import App from './App.vue'
import './styles.css'
// 引入练习模块以注册 store 的拦截 / 完成事件钩子
import './practice/drills'
import { dnd } from './composables/useDnd'
import { store } from './store/doc'

createApp(App).mount('#app')

// 仅本地开发时暴露状态，便于自动化验证与排障（生产构建中 import.meta.env.DEV 为 false）
if (import.meta.env.DEV) {
  ;(window as unknown as { __tocDnd?: unknown; __tocStore?: unknown }).__tocDnd = dnd
  ;(window as unknown as { __tocDnd?: unknown; __tocStore?: unknown }).__tocStore = store
}
