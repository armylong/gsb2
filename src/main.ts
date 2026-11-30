import { createApp } from 'vue'
import App from './App.vue'
import { initSession } from './domain/store'
import './styles.css'

initSession()

createApp(App).mount('#app')
