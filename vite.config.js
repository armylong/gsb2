import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// 双入口小样:
//   full        完整站(路由 + 章节 + 大图)
//   embed       嵌入提示组件入口(只带提示所需资源)
//   demo-single 宿主演示页: 单个嵌入实例
//   demo-double 宿主演示页: 两个并排嵌入实例
export default defineConfig({
  plugins: [react()],
  build: {
    manifest: true,
    rollupOptions: {
      input: {
        full: 'full.html',
        embed: 'embed.html',
        'demo-single': 'demo-single.html',
        'demo-double': 'demo-double.html',
      },
      output: {
        // react/react-dom 打进具名 vendor chunk, 便于在报告里核对共用成本
        manualChunks(id) {
          if (id.includes('node_modules/react') || id.includes('node_modules/scheduler')) {
            return 'vendor'
          }
        },
      },
    },
  },
})
