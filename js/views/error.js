// views/error.js —— 加载失败占位（AbortError 不会走到这里，router 已拦截）
export function mountError(root, err, routeId) {
  root.innerHTML = `
    <div class="demo">
      <div class="demo-head">
        <h2>示范加载失败</h2>
        <a class="btn" href="#/">← 返回纸桥说明</a>
      </div>
      <div class="demo-info">
        <h3>${routeId}</h3>
        <p>${String(err && err.message || err)}</p>
        <p style="margin-top:10px">
          <a class="btn btn-primary" href="#${routeId === 'intro' ? '/' : '/' + routeId}">重试</a>
        </p>
      </div>
    </div>
  `;
  return () => {};
}
