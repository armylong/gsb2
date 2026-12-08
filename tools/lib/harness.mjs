import { startStaticServer } from '../static-server.mjs';

// 在本机静态站点上跑一个场景。每轮独立端口与独立浏览器上下文，保证「冷开」真正冷。
export async function withServer(distDir, samplesDir, fn) {
  const { server, port } = await startStaticServer(distDir, { samplesDir });
  try {
    return await fn({ port, baseUrl: `http://127.0.0.1:${port}` });
  } finally {
    await new Promise((r) => server.close(r));
  }
}

// CDP 报告的 script url 常带查询串或为 file:// 内部脚本；只保留本场景站点下的资源，
// 并以「站点相对路径」为键（如 assets/index-xxxx.js），这样文件名带 hash 变化也能对上 chunk。
export function urlKey(url, origin) {
  try {
    const u = new URL(url);
    if (u.origin !== origin) return null;
    return u.pathname.replace(/^\/+/, '');
  } catch {
    return null;
  }
}
