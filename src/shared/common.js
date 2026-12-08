// 两个页面都用到的公共逻辑，构建时会被拆成共享 chunk
export function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  return `${(bytes / 1024).toFixed(1)} KB`;
}

export function today() {
  return new Date().toISOString().slice(0, 10);
}

// 占体积的公共文案，保证共享 chunk 在产物里有可感知的大小
export const SHARED_COPY = `
共享模块：首页与工具页都会引用，Rollup 会把它拆成独立 chunk。
首屏预算按入口闭包计算时，这份 chunk 在同一条访问里只记一次；
从首页再点进工具页时，因为浏览器缓存里已经有它，增量预算不应重复计入。
`.repeat(6);
