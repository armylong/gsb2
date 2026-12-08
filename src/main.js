import { createApp } from 'vue'
import App from './App.vue'
import './styles/base.css'
import './styles/notice-en.css' // 英文是入口语言：只带本页要用的英文字体和样式
import { startMetrics } from './metrics'

startMetrics()
createApp(App).mount('#app')
