import { createApp } from 'vue'
import App from './App.vue'
import { router } from './router'
import './style.css'
import { loadPublished } from './offline/publish'
import { refreshSaved } from './offline/store'

async function bootstrap() {
  await Promise.all([loadPublished(), refreshSaved()])
  createApp(App).use(router).mount('#app')
}

void bootstrap()
