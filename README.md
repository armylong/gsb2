# 印章校样插件 · 按需加载演示

一个纯 TypeScript + Vite 的演示页，复刻并定位线上问题：**校样模块所有文件都下载完成了，却仍然不能盖章**。
根因是插件内部的启动顺序依赖事件监听，慢网下两个必要依赖的到达顺序发生反转，事件在监听注册前派发，初始化永远不完成。

演示同时提供缺陷版与修复版，可在真实 Chrome 中对照资源顺序、初始化事件与可见印章。

## 快速开始

```bash
npm install
npm run dev        # 本地手动体验：http://localhost:5173
npm run build      # 类型检查 + 产物构建（chunk 拆分可在 dist/assets 查看）
npm run compare    # 真实 Chrome 自动化对照（自动起 preview，结果在 test-results/）
```

`compare` 使用 `playwright-core` 驱动**本机已安装的 Chrome**，不下载浏览器；如 Chrome 不在默认路径，
修改 `scripts/compare.ts` 顶部的 `CHROME_CANDIDATES`。

## 页面操作

- 顶栏 A− / A+ 调整文稿字号（14–28px），盖章位置用百分比坐标锚定，字号变化不跑位
- 点击正文任意位置 = 选定一处盖章位置；**首次点击才下载校样插件**，加载中可连点多处
- 右侧校样面板：
  - 切换**缺陷版（事件监听）/ 修复版（Promise + 就绪队列）**
  - 慢网预设与两组延迟滑块，自由构造「引擎先到 / 素材先到」两种到达顺序
  - 切换两枚内置印章：合同专用章（圆形）/ 财务专用章（椭圆），仅影响此后新盖的章
  - 实时资源监控、初始化事件时间线、下载完成时刻 vs 可以盖章时刻
- 收起 / 展开校样面板不重启插件；保存样稿写入 localStorage，刷新后纯本地恢复视图（不触发插件下载）

也可用 URL 参数直达场景：`?version=fixed&engineDelay=2200&assetsDelay=300`。

## 架构：入口轻量、插件按需

构建产物（`npm run build` 后可见）：

| chunk | 内容 | 何时加载 |
| --- | --- | --- |
| `index.js`（≈14KB） | 文稿、面板、宿主编排 | 页面初始 |
| `buggy-proof.js` / `fixed-proof.js` | 两版校样实现 | 首次选定盖章位置时动态 `import()` |
| `resources.js` | 资源加载器 | 随插件 chunk |
| `seals.js` | SVG 印章绘制 | 插件 chunk 之后、真正落章时 |
| `/resources/seal-engine.json` | 引擎依赖（真实 HTTP） | 插件启动时 |
| `/resources/seal-assets.json` | 素材依赖（真实 HTTP） | 插件启动时 |

两个 JSON 资源走真实 fetch，延迟由 `vite.config.ts` 的中间件读取 `?delay=<ms>` 实现
（dev 与 preview 均生效，响应带 `Cache-Control: no-store`），因此 Chrome Network 面板里
看到的是真实请求时序，而非 `setTimeout` 假象。

## 缺陷版为什么会卡（`src/proof/buggy-proof.ts`）

1. 引擎下载完后通过 `EventTarget` 派发 `engine-ready`；
2. `engine-ready` 的监听却在**素材包下载完的回调里**才注册；
3. 慢网下引擎先到 → 事件派发时无人监听 → 永久错过。两个资源都 200 完成，插件状态停在 loading，
   约 1.4s 后被标记为 `stalled（下载完成但不可用）`；
4. 未就绪期间的盖章请求没有队列，直接丢弃，文稿上出现红色「丢」标记。

修复版（`src/proof/fixed-proof.ts`）：

1. 两个资源回调只标记自身完成，`Promise.all` 汇合后统一触发 ready——先到等后到，顺序反转也安全；
2. 未就绪的盖章请求进入就绪队列，ready 后按序兑现，操作不丢；
3. 宿主层（`src/proof/host.ts`）另有单飞与激活队列：动态 import 飞行期间的请求不被吞，
   面板收起再展开复用同一实例（`instanceCount` 恒为 1）。

## 自动化对照（需求 5）

`npm run compare` 跑 5 个场景、36 条断言，全部通过：

| 场景 | 版本 / 顺序 | 终态 | 加载中两处操作 | 可见印章 |
| --- | --- | --- | --- | --- |
| 01 | 缺陷版 · 引擎先到（反转） | **stalled** | 丢弃 ×2 | 0 |
| 02 | 缺陷版 · 素材先到 | ready | 丢弃 ×2，终态后补盖成功 ×1 | 1 |
| 03 | 修复版 · 引擎先到（反转） | ready | 排队兑现 ×2，补盖 ×1 | 3 |
| 04 | 修复版 · 素材先到 | ready | 排队兑现 ×2，补盖 ×1 | 3 |
| 05 | 修复版 · 生命周期（连选两处、切章、收起再展开、保存） | ready | 全部兑现 | 4（样稿存 3 处） |

产物在 `test-results/`：每场景的截图、完整时间线（`*.timeline.txt`）、状态快照（`*.snapshot.json`）
与汇总 `report.md`。同一份文稿下可以直接对比：**下载成功（两个资源 200）与插件可用（ready 事件）是两个独立时刻**。

## 目录结构

```
src/
  main.ts               文稿页与面板、URL 参数、自动化钩子 window.sealDemo
  proof/
    host.ts             宿主编排：动态 import 单飞、激活队列、单例计数
    buggy-proof.ts      缺陷版（事件监听，顺序反转卡死 + 无就绪队列）
    fixed-proof.ts      修复版（Promise 汇合 + 就绪队列）
    resources.ts        两个真实 HTTP 依赖的加载器与下载时序记录
    seals.ts            两枚内置印章的 SVG 绘制
    types.ts            共享类型与时间线
public/resources/       模拟引擎 / 素材 JSON 载荷
scripts/compare.ts      真实 Chrome 五场景对照
```
