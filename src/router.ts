import { createRouter, createWebHashHistory } from 'vue-router'

export const router = createRouter({
  // hash 路由：关掉网络重开页面时，index.html 已经缓存，地址仍可直接进入各页
  history: createWebHashHistory(),
  routes: [
    { path: '/', name: 'home', component: () => import('./views/HomeView.vue') },
    { path: '/read/:themeId', name: 'reader', component: () => import('./views/ReaderView.vue'), props: true },
    { path: '/storage', name: 'storage', component: () => import('./views/StorageView.vue') },
    { path: '/demo', name: 'demo', component: () => import('./views/DemoView.vue') },
  ],
})
