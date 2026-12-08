# 双入口小样: 乐器维护说明

一份内容, 两个入口:

- **完整站** (`full.html`): hash 路由 + 章节说明 + 大尺寸插图
- **嵌入提示** (`embed.html`): 只带一条维护提示所需资源的轻量组件, 通过 `mountTip(el, { tipId })` 挂到任意宿主页面
- **宿主演示** (`demo-single.html` / `demo-double.html`): 单个 / 两个并排嵌入实例

## 目录

```
src/
  shared/    共用模块(湿度逻辑 + HumidityBadge), 构建期拆为共享 chunk
  full/      仅完整站: router.js, chapters.js, assets/*.svg(大图)
  embed/     嵌入组件: widget.jsx(公开 mountTip), TipCard.jsx, tips.js
  demo/      宿主演示页入口
scripts/
  gen-assets.mjs  生成大尺寸 SVG 插图
  verify.mjs      真实浏览器(Playwright)抓请求 + 交互断言
  report.mjs      汇总实测数据生成 REPORT.md
```

## 命令

```bash
npm install
npm run build    # 构建四个入口到 dist/
npm run check    # build + 真实浏览器核对 + 生成 REPORT.md
npm run dev      # 开发调试(打开 /full.html /embed.html /demo-single.html /demo-double.html)
```

## 设计要点

- **隔离**: 路由与大图只在 `full` 入口的依赖图里; 嵌入侧只引入 `widget.jsx` 依赖链
- **实例独立**: `mountTip` 每次调用独立 `createRoot`, 内容由 `tipId` 决定, 状态互不影响
- **共用只计一次**: react/react-dom 拆为 `vendor` chunk, 共用业务模块与嵌入组件各为共享 chunk; 同页第二实例 0 额外请求
- **样式范围**: 全部 CSS Modules, 类名哈希隔离

实测请求清单与构建核对见 [REPORT.md](REPORT.md)。
