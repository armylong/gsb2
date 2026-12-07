import { createApp } from 'vue'
import App from './App.vue'
import { lab } from './store/lab'
import './style.css'

createApp(App).mount('#app')

// 本地自检钩子：浏览器端自动化验证直接读取状态（不影响界面与计算）
;(window as unknown as { __lab: typeof lab }).__lab = lab
