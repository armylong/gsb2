// views/loading.js —— 动画分包加载中的占位（显示本路由声明的加载范围，便于核对）
export function mountLoading(root, manifest) {
  root.innerHTML = `
    <div class="demo">
      <div class="demo-head">
        <h2>${manifest.title}</h2>
        <a class="btn" href="#/">← 返回纸桥说明</a>
      </div>
      <div class="demo-stage">
        <div class="stage-overlay" role="status">正在加载示范资源…</div>
        <svg viewBox="0 0 800 360" width="800" height="360" aria-hidden="true">
          <rect width="800" height="360" fill="#faf8f3"/>
        </svg>
      </div>
      <div class="demo-info">
        <h3>本路由加载范围（MANIFEST 声明）</h3>
        <p>${[...manifest.chunks, ...manifest.assets]
          .map((s) => `<code>${s}</code>`).join('　')}</p>
      </div>
    </div>
  `;
  return () => { /* 无额外资源需要释放 */ };
}
