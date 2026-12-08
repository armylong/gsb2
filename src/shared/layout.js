// 站点共用外壳：导航 + 页面挂载点。两个路由共享，属于共享 chunk。
export function layout(activeRoute) {
  const nav = [
    { href: './index.html', label: '风向故事', key: 'wind' },
    { href: '../climate/index.html', label: '气候档案（同图例的另一条路径）', key: 'climate' },
  ];
  return `
    <header class="topbar">
      <span class="brand">气象演示站 · 缓存交接 Demo</span>
      <nav>
        ${nav
          .map(
            (n) =>
              `<a class="${n.key === activeRoute ? 'active' : ''}" href="${n.href}">${n.label}</a>`,
          )
          .join('')}
      </nav>
    </header>
    <main id="app"></main>
  `;
}

export function mount(html) {
  document.querySelector('#app').innerHTML = html;
}
