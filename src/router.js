// 极简 hash 路由：每个页面用动态 import() 懒加载，
// 这样 Vite 会给每个子页打出独立 chunk，首屏只取当前路由那一份。
const routes = {
  '/home': () => import('./pages/home.js'),
  '/tools': () => import('./pages/tools.js'),
};

export function currentPath() {
  return location.hash.replace('#', '') || '/home';
}

export async function render(container) {
  const path = currentPath();
  const loader = routes[path] || routes['/home'];
  const module = await loader();
  container.innerHTML = '';
  await module.mount(container);
}

export function start(container) {
  const nav = () => render(container);
  window.addEventListener('hashchange', nav);
  if (!location.hash) {
    location.hash = '/home';
  } else {
    nav();
  }
}
