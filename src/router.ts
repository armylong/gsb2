import { createRouter, createWebHashHistory } from 'vue-router'
import HomePage from './pages/HomePage.vue'
import WordsPage from './pages/WordsPage.vue'
import SentencesPage from './pages/SentencesPage.vue'
import DrillPage from './pages/DrillPage.vue'

/**
 * 使用 hash 历史：本地 `npm run dev`、`vite preview` 以及把 dist 放到
 * 任意静态目录都能直接打开，不需要服务端 rewrite 配置。
 */
export const router = createRouter({
  history: createWebHashHistory(),
  routes: [
    { path: '/', name: 'home', component: HomePage, meta: { title: '课程首页' } },
    { path: '/words', name: 'words', component: WordsPage, meta: { title: '词语课' } },
    { path: '/sentences', name: 'sentences', component: SentencesPage, meta: { title: '例句课' } },
    { path: '/drill', name: 'drill', component: DrillPage, meta: { title: '本地演练' } },
    { path: '/:pathMatch(.*)*', redirect: '/' }
  ],
  scrollBehavior() {
    return { top: 0 }
  }
})

router.afterEach((to) => {
  document.title = `${(to.meta.title as string | undefined) ?? '语听工坊'} · 语听工坊`
})
