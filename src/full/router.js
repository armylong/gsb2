// 仅完整站使用的 hash 路由 —— 嵌入口不引入此模块。
export function createRouter(routes, onChange) {
  function current() {
    const hash = location.hash.replace(/^#\/?/, '')
    return routes.find((r) => r.path === hash) || routes[0]
  }
  window.addEventListener('hashchange', () => onChange(current()))
  return {
    current,
    navigate(path) {
      location.hash = `#/${path}`
    },
  }
}
