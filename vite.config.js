import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'

// 模拟"首次访问字体被拖慢"：仅对 /fonts/* 响应加固定延迟，
// 默认 1200ms，可用 FONT_DELAY_MS 覆盖（复测时保持稳定条件）。
function fontDelay() {
  const ms = Number(process.env.FONT_DELAY_MS ?? 1200)
  return {
    name: 'font-delay',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (req.url?.startsWith('/fonts/')) {
          setTimeout(next, ms)
        } else {
          next()
        }
      })
    },
  }
}

export default defineConfig({
  plugins: [vue(), fontDelay()],
  server: { port: 5173, strictPort: true },
})
