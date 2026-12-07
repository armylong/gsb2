import { defineConfig, type Plugin } from 'vite'
import vue from '@vitejs/plugin-vue'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

/**
 * 把 popstate 探针经典脚本内联进 index.html 的 <head>，
 * 保证它在所有 ES 模块（含 vue-router）之前同步执行、抢先绑定 popstate。
 *
 * 不能用普通 <script src="/src/...">：那个路径在 dev 下可用，但生产构建不会
 * 把根目录引用的文件产出到 dist，深链刷新时会回退成 HTML 而静默失败。
 * 内联后 dev 与生产行为一致，且不依赖任何外部文件路径。
 */
function inlinePopSpy(): Plugin {
  const probePath = resolve(__dirname, 'src/pop-spy-bootstrap.js')
  return {
    name: 'inline-pop-spy',
    transformIndexHtml() {
      const code = readFileSync(probePath, 'utf-8')
      return [
        {
          tag: 'script',
          injectTo: 'head-prepend',
          // 经典脚本（非 module），同步阻塞执行，最早注册 popstate
          children: code
        }
      ]
    }
  }
}

export default defineConfig({
  plugins: [vue(), inlinePopSpy()],
  server: {
    port: 5199,
    strictPort: true
  }
})
