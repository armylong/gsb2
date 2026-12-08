# 网页产物缓存交接 Demo

用一个内置的「风向故事」站点，演示**指纹化产物的 HTTP 缓存如何在跨版本回访时被复用**，
并以**真实 Chrome 冷开 + CDP 运行时记录**证明：哪些产物本可以从缓存读、哪些确实改了必须重下。

## 要回答的问题

> 一次只改介绍文案的更新，回访用户却重新下载了整个演示站——哪些下载本来可以避免？

## 站点结构

| 路由 | 内容 |
| --- | --- |
| `/wind/` | 风向故事页：介绍文案（`intro`）+ 常用图例（`legend`）+ **点击后才动态 import 的动画**（`animation`） |
| `/climate/` | 气候档案路径：与风向页**引用同一份 `legend` 共享 chunk**，用于验证跨路径的缓存收益 |

产物由 Vite 构建，文件名带内容哈希；`intro / legend / layout / animation` 通过 `manualChunks`
拆成文件名自带角色的独立块。

## 三个本地版本（本机轮换两次“发布”）

| 版本 | 改动内容 |
| --- | --- |
| v1 | 基线 |
| v2 | **只改 `intro.js` 介绍文案**（图例/动画/外壳/样式一律不动） |
| v3 | 在 v2 基础上**真改 `legend.js` 图例模块**（新增“烈风”一级），介绍保持 v2 文案 |

v2/v3 的改动通过构建期虚拟模块补丁注入（`scripts/build-all.mjs` 里的 `patchPlugin`），
磁盘上的 `src/` 源码始终是 v1，补丁内容在报告里可查。

## 缓存策略（`tools/server.mjs`）

- `/assets/*`（哈希指纹）：`Cache-Control: public, max-age=31536000, immutable` → 不重新验证
- HTML 等无指纹文件：`Cache-Control: no-cache` + `ETag` → 每次回访协商，未变返回 `304`、无 body 重传
- 版本切换通过重建 `releases/current` 软链实现，服务器进程不重启，缓存键的 origin 完全一致

## 一键运行

```bash
npm install
npm run demo          # 构建三版 → 起服务器 → 真实 Chrome 追踪 → 生成对比报告并打开
```

分步运行：

```bash
npm run build:all     # 产出 releases/{v1,v2,v3} 与各自 manifest.json（含 SHA-256）
npm run serve         # 本地服务器（默认 8123，releases/current 为站点根）
npm run trace         # 真实 Chrome 冷开/回访追踪 → releases/trace.json
npm run report        # 合成静态对比页 → releases/report/index.html
npm run shots         # 渲染截图 → releases/shots/
HEADFUL=1 npm run trace   # 用可见的有头 Chrome 跑（默认 headless=new，两者结果一致）
```

## 九阶段追踪（同一全新 Chrome 用户目录，跨版本不换 profile）

| 阶段 | 动作 | 预期 |
| --- | --- | --- |
| P1 | v1 冷开 `/wind/`（空缓存） | 全部 **200 完整下载** |
| P2 | v1 冷开 `/climate/` | 仅入口+HTML 下载，共享图例等**磁盘命中** |
| P3 | v1 首次点开动画 | 懒加载 chunk **首次 200**，其余命中 |
| P4 | v1 回访 `/wind/`（新标签页） | 哈希资源**磁盘命中零传输**，HTML **304 重验** |
| P5 | 发布 v2 后回访 `/wind/` | 只重下 intro 与 wind 入口；图例/动画/样式仍命中 |
| P6 | v2 回访 `/climate/` | **同一份图例在另一条路径上仍磁盘命中** |
| P7 | v2 再点开动画 | 内容未变，动画 chunk **磁盘命中** |
| P8 | 发布 v3 后回访 `/wind/` | 新 legend/wind 入口 200；未改动块仍命中 |
| P9 | v3 回访 `/climate/` | 同一份新图例在另一路径磁盘命中 |

## 判定口径（关键：不靠文件名猜命中）

所有结论只采信 **Chrome DevTools Protocol 运行时事件**：

- **磁盘命中**：`Network.responseReceived` 的 `fromDiskCache=true`，`encodedDataLength=0`，请求未出网
- **304 重新验证**：请求出网携带 ETag、无 body 重传。注意 Chrome 会把 304 在 CDP 里**合成成 200 事件**，
  本工具依据 `encodedDataLength` 仅含头部字节还原，并与服务器 `releases/server-access.ndjson`
  的 304 计数**双向交叉校验**
- **200 完整下载**：真实传输完整 body

辅以 Chrome 用户目录内真实缓存目录（`Default/Cache/Cache_Data` 等）的**体积增量**：
回访阶段 Δ=0 KB，只有真实下载时才增长。所有 HTML 都叫 `index.html`，但 wind 的 HTML
三版内容互异、climate 的 HTML 在 v1→v2 内容相同而 v3 才变——同名文件可能同也可能不同，
只有运行时协商（304/200）能区分，因此本 Demo 从不拿文件名当命中证据。

## 产物与证据清单

```
releases/
├── v1|v2|v3/           # 三次构建产物 + manifest.json（每产物含 sha256/bytes/角色）
├── manifests.json      # 三版汇总（报告的产物差异矩阵数据源）
├── trace.json          # 九阶段 CDP 追踪原始记录（每请求的 verdict/传输字节/缓存头）
├── server-access.ndjson# 服务器侧 304/200 事实日志（交叉校验用）
├── report/index.html   # ★ 交接对比报告（数据内联，双击可开，无需服务器）
└── shots/              # 页面与报告截图
```

## 结论

只改文案（v2）时，wind 与 climate 两条路径上的共享图例、外壳、样式、懒加载动画的 URL
全部不变，回访零传输命中；真正发生下载的只有 intro 块与引用它的入口。只有当模块内容
真的改变（v3 的 legend），其哈希文件名才变化并触发下载，且变更边界严格限定在相关产物。
