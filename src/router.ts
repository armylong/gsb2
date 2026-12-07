import { createRouter, createWebHistory } from 'vue-router'

export const router = createRouter({
  history: createWebHistory(),
  routes: [
    {
      path: '/',
      name: 'list',
      component: () => import('./views/ListView.vue'),
    },
    {
      path: '/specimen/:id',
      name: 'detail',
      component: () => import('./views/DetailView.vue'),
      props: true,
    },
    { path: '/:pathMatch(.*)*', redirect: '/' },
  ],
  // 滚动位置由列表的「锚点恢复」逻辑与详情页自行管理，
  // 避免路由默认的滚到顶部与恢复动画互相打架。
  scrollBehavior: () => false,
})
