import { createApp } from 'vue'
import App from './App.vue'
import { router } from './router'
import { audition } from './audio/manager'
import './styles.css'

createApp(App).use(router).mount('#app')

// 仅开发环境暴露管理器，便于本地冒烟 / 控制台核对状态（生产构建会被 tree-shake 掉分支）
if (import.meta.env.DEV) {
  ;(window as unknown as Record<string, unknown>).__audition = audition
}
