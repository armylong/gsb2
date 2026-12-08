import { defineConfig, type PluginOption } from 'vite';

/**
 * 给 /resources 下的模拟插件资源注入可配置的下载延迟。
 * 延迟毫秒数通过查询串 ?delay=<ms> 指定，由 src/proof/resources.ts 拼接。
 * dev 与 preview 两种服务器都挂同一套中间件，保证构建后也能复现慢网。
 */
function slowResources(): PluginOption {
  const middleware = (req: { url?: string }, res: import('node:http').ServerResponse, next: () => void) => {
    const url = req.url ?? '';
    const match = url.match(/^\/resources\/[^?]+\?.*delay=(\d+)/);
    if (match) {
      const delay = Number(match[1]);
      setTimeout(() => {
        // 模拟资源每次都要真实下载，避免缓存把"下载完成"时刻吃掉
        res.setHeader('Cache-Control', 'no-store');
        next();
      }, delay);
      return;
    }
    next();
  };

  return {
    name: 'slow-resources',
    configureServer(server) {
      server.middlewares.use(middleware);
    },
    configurePreviewServer(server) {
      server.middlewares.use(middleware);
    },
  };
}

export default defineConfig({
  plugins: [slowResources()],
  build: {
    target: 'es2022',
    rollupOptions: {
      output: {
        // 让按需 chunk 的文件名可读，Chrome Network 面板里一眼能认出插件包
        chunkFileNames: 'assets/[name].js',
        entryFileNames: 'assets/[name].js',
      },
    },
  },
});
