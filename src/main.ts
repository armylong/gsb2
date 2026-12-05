import { createApp } from 'vue'
import App from './App.vue'
import './style.css'
import { feed, reading, away } from './store/console'
import { keeper } from './ui/keeper'

createApp(App).mount('#app')

// 仅开发环境暴露最小调试句柄，便于自动化自检与排障（生产构建会被剔除）
if (import.meta.env.DEV) {
  ;(window as unknown as Record<string, unknown>).__rubbing = { feed, reading, away, keeper }
}
