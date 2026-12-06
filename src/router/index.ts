import { createRouter, createWebHashHistory } from 'vue-router'
import HomePage from '../pages/HomePage.vue'
import ShortFormPage from '../pages/ShortFormPage.vue'
import LongFormPage from '../pages/LongFormPage.vue'

export const router = createRouter({
  history: createWebHashHistory(),
  routes: [
    { path: '/', name: 'home', component: HomePage, meta: { title: '实验说明' } },
    { path: '/short', name: 'short', component: ShortFormPage, meta: { title: '短表单 · 快速登记' } },
    { path: '/long', name: 'long', component: LongFormPage, meta: { title: '长表单 · 需求登记' } },
    { path: '/:pathMatch(.*)*', redirect: '/' },
  ],
  scrollBehavior() {
    // 模拟舞台内部自己管理滚动位置，路由切换不操作 window 滚动
    return { top: 0 }
  },
})

router.afterEach((to) => {
  document.title = `${(to.meta.title as string | undefined) ?? '底部弹层实验室'} · 底部弹层键盘实验室`
})
