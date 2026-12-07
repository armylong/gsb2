import { createRouter, createWebHistory } from 'vue-router'

/**
 * 路由工厂。
 *
 * popstate 探针由 index.html 内联的经典脚本（见 vite.config.ts 的 inlinePopSpy）
 * 在所有 ES 模块之前同步注册，监听顺序天然先于 vue-router，因此这里用普通工厂
 * 创建 router 即可，无需关心模块加载顺序。
 *
 * 视图用懒加载做代码分包，目录页与编辑页各自独立成 chunk。
 */
export function createAppRouter() {
  return createRouter({
    history: createWebHistory(),
    routes: [
      {
        path: '/',
        name: 'home',
        component: () => import('../views/HomeView.vue')
      },
      {
        path: '/drafts/:id',
        name: 'draft',
        component: () => import('../views/DraftView.vue'),
        props: true
      },
      { path: '/:pathMatch(.*)*', redirect: '/' }
    ],
    // 正常到达新页回到顶部；“留下”的视口还原由编辑器自己负责
    scrollBehavior() {
      return { top: 0 }
    }
  })
}
