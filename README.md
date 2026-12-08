# 苹果分级示意页 · 窄屏折叠模式（懒加载）与真实 Chrome 取证

一个零依赖静态站（原生 ES Modules，无打包器），演示响应式折叠的正确做法，
并内置一套"旧模式（两区同启 + CSS 隐藏）"对照页，用真实 Chrome 量化"先构建再隐藏"的开销。

## 目录结构

```
public/
  index.html            新模式入口：主包只含分级区，例图区动态 import
  legacy.html           旧模式对照：两个区静态 import 同时启动，窄屏仅 CSS 隐藏
  css/app.css
  js/
    grading-data.js     分级标准数据（主包，首屏需要）
    store.js            跨区共享状态（筛选、抽屉开合），两区的唯一状态来源
    sizing.js           尺寸分级区（静态 import，单例 DOM 节点）
    examples-loader.js  例图模块加载器：在途单例 Promise + 失败重试 cache-bust
    examples.js         例图注释区（懒加载：动态 import 后才 fetch 数据、加载图片）
    layout.js           布局控制器：matchMedia 跨断点搬移单例节点，不重建
    legacy-boot.js      旧模式引导
  data/annotations.json 例图注释数据（懒取）
  images/apple-*.svg    10 张样品图（懒取）
server/server.mjs       零依赖静态服务器（支持 ?delay= 与 ?fail=1 测试参数）
tools/generate-images.mjs
e2e/                    puppeteer-core + CDP 真实 Chrome 测试
reports/                每次测试生成的 results.json、report.md 与截图
```

## 运行

```bash
npm install                 # 只装 puppeteer-core（使用系统 Chrome，不下载 Chromium）
node tools/generate-images.mjs
node server/server.mjs      # http://127.0.0.1:8123
npm run test:e2e            # 跑三组真实 Chrome 测试，输出 reports/
```

- 新模式：http://127.0.0.1:8123/
- 旧模式对照：http://127.0.0.1:8123/legacy.html
- 慢加载模拟：`/?delayJs=2200`（例图模块服务端延迟 2.2s）
- 失败模拟：服务器对任意资源支持 `?fail=1`；e2e 用 CDP 拦截制造 404

断点为 760px：宽屏两区并列；窄屏第一眼只有分级区，例图通过底部抽屉单独打开。

## 核心设计：如何保证"移动端只做它该做的事"

1. **代码分割在 import 层面，而非 CSS 层面。**
   `index.html` 的静态脚本图里没有 `examples.js`。窄屏冷开时，浏览器根本不知道例图模块的存在，
   自然不会请求它的脚本、`annotations.json` 和任何图片——在 Network 面板可直接验证"请求不存在"，
   而不是"请求了但元素被 `display:none`"。
2. **触发时机只有两个**：窄屏用户点开抽屉；窗口进入宽屏。由 `examples-loader.js` 的
   单例 in-flight Promise 保证并发触发（如加载途中调宽）只产生一次 import、一次初始化。
3. **状态单例 + 节点搬移**：两个面板各自只创建一次 DOM 节点。跨断点时 `layout.js` 把同一节点
   在插槽间 `appendChild`，筛选条件存于共享 `store`，滚动位置由滚动事件持续记录、布局结算后恢复——
   反复跨断点不重建、不重复请求、不丢状态。
4. **失败路径完整**：模块 404、数据 404、单图 404 三级失败各有独立错误 UI 与重试；
   模块重试带唯一查询串绕过失败的模块映射；分级区不受例图失败影响。

## 如何证明（取证方式）

`e2e/` 用 puppeteer-core 驱动系统真实 Chrome（非模拟），通过 CDP 采集：

- **Network 域**：每个请求的 URL/类型/状态/编码体积，给出完整请求清单与去重统计；
- **PerformanceObserver(longtask)** 与 Navigation Timing：主线程长任务与导航阶段计时；
- **Performance.getMetrics**：DOM 节点数、JS 堆、事件监听器数；
- 页内 `performance.mark/measure`：例图 fetch 与 init 的执行次数（验证单飞）；
- DOM 探针：面板实例数、节点身份（跨断点是否同一引用）、卡片/图片计数。

最新测量结果见 `reports/report.md`。窄屏冷开的关键对照（同一份页面数据）：

| 指标（窄屏冷开，用户未操作） | 新模式 | 旧模式 |
|---|--:|--:|
| 网络请求数 | 8 | 18 |
| 例图相关请求 | 0（仅加载器壳） | 12（模块+数据+10 图） |
| DOM 节点 | 217 | 829 |

旧模式窄屏截图与新模式视觉无差异，但网络面板证明：脚本已执行、数据已 fetch、图片已请求、
DOM 已构建——CSS 隐藏只关掉了渲染，关不掉这些开销。

## 三组测试覆盖的场景

1. **冷启动对照**：窄/宽 × 新/旧模式的请求清单、体积、主线程与 DOM 指标；
2. **跨断点**：窄屏筛选 → 开抽屉 → 窄宽窄宽多次切换，断言筛选/滚动/单例延续与请求零重复；
3. **失败与中断**：模块 404 重试、窄屏慢加载途中调宽的在途复用、数据 404 重试、单图 404 容错。
