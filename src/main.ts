import { createApp } from 'vue'
import App from './App.vue'
import { state, actions, bundle, gapMap } from './store'
import './styles.css'

createApp(App).mount('#app')

// 本地工具：暴露工作台句柄，便于控制台/自动化核对状态与动作
;(window as unknown as { __dualClock?: unknown }).__dualClock = { state, actions, bundle, gapMap }
