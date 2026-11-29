import { createApp } from 'vue'
import App from './App.vue'
import './styles/base.css'
import { MAIL_CSS } from './styles/mailStyles'

// 邮件内容样式以字符串常量维护 (核对单要原样内联), 这里注入到页面。
const style = document.createElement('style')
style.dataset.mailStyles = 'true'
style.textContent = MAIL_CSS
document.head.appendChild(style)

createApp(App).mount('#app')
