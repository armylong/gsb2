import { defineConfig, type Plugin } from 'vite';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const manualEntry = fileURLToPath(new URL('./src/manual/index.ts', import.meta.url));

/**
 * 开发服务器下的故障注入开关，与 scripts/serve-dist.mjs 实现同一套契约：
 *   POST /__fault/on | /__fault/off   GET /__fault/state
 * 故障开启时，/src/manual/ 下的模块请求直接 404，用来演示手册资源失败。
 */
function devFaultPlugin(): Plugin {
  let fault = false;
  return {
    name: 'lab-fault-injection',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const url = req.url ?? '';
        if (url.startsWith('/__fault/state')) {
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({ fault }));
          return;
        }
        if (url.startsWith('/__fault/on') && req.method === 'POST') {
          fault = true;
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({ ok: true, fault }));
          return;
        }
        if (url.startsWith('/__fault/off') && req.method === 'POST') {
          fault = false;
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({ ok: true, fault }));
          return;
        }
        if (fault && url.includes('/src/manual/')) {
          res.statusCode = 404;
          res.setHeader('Cache-Control', 'no-store');
          res.end('fault injection: manual module 404');
          return;
        }
        next();
      });
    },
  };
}

// 优化版（默认构建）：读数页首包只含读数代码；手册是独立动态 chunk，首次打开才下载。
export default defineConfig({
  base: './',
  plugins: [devFaultPlugin()],
  build: {
    outDir: 'dist',
    target: 'es2020',
    cssCodeSplit: false,
    rollupOptions: {
      output: {
        // 把整本手册固定到可预测的 chunk 名，便于发布包核对与故障注入精准命中
        manualChunks: {
          manual: [manualEntry],
        },
      },
    },
  },
});
