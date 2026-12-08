// 懒加载动画 chunk：用户不点开就永远不会下载。
// 刻意保持稳定：v2 / v3 都不修改本文件，用于观察“从未访问过的资源”与“未变化资源”的区别。
export function renderWindAnimation(el) {
  el.innerHTML = `
    <div class="wind-stage" role="img" aria-label="风向循环动画">
      <span class="arrow a1">➤</span>
      <span class="arrow a2">➤</span>
      <span class="arrow a3">➤</span>
      <span class="arrow a4">➤</span>
    </div>
    <p class="hint">动画 chunk 已执行：西北风 → 北风 → 东北风 → 东风 循环。</p>
  `;
}
